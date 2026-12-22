require "net/http"

# Meesho's bulk catalog upload, done the way the panel's Catalog Uploads → Bulk upload page does it.
# Queued by Django (Bulk Listing / Quadrant Cropper):
#
#   categories   the category tree, and the categories the account lists in, kept as snapshots for the
#                category picker.
#   prefill      on the catalog account (Rudam): every cropped photo uploaded to Meesho
#                (uploadSingleCatalogImages), then Meesho's prefilled sheet for the category asked for —
#                initiatePrefillRequest (one row per photo, the photo as its front image),
#                generatePrefillTemplate, fetchPrefillPollingData until the sheet is made, the sheet
#                downloaded, acknowledgeDownloadRequest. Kept on the MeeshoCatalogUpload; Bulk Listing opens it.
#   upload       a finished Bulk Listing sheet sent to one business's Meesho (UploadBulkTemplate), then
#   status       Meesho's list of uploaded sheets read until its check of the sheet is done.
class MeeshoCatalogJob
  include Sidekiq::Job
  # Its own queue and threads (initializers/sidekiq.rb): never behind the long Meesho jobs.
  sidekiq_options queue: "catalog", retry: false

  BASE = "/api/cataloging"
  PREFETCH = "/api/container/supplier/prefetch-supply-data"
  TREE = "#{BASE}/bulkCatalogUpload/fetchCategoryTreeOld/v2"
  YOURS = "#{BASE}/catalog-upload/fetch-your-categories-list/v2"
  IMAGE = "#{BASE}/singleCatalogUpload/uploadSingleCatalogImages"
  PREFILL = "#{BASE}/bulkCatalogUpload/initiatePrefillRequest"
  GENERATE = "#{BASE}/bulkCatalogUpload/generatePrefillTemplate"
  POLL = "#{BASE}/bulkCatalogUpload/fetchPrefillPollingData"
  ACK = "#{BASE}/bulkCatalogUpload/acknowledgeDownloadRequest"
  UPLOAD = "#{BASE}/bulkCatalogUpload/UploadBulkTemplate"
  LIST = "#{BASE}/bulkCatalogUpload/fetchBulkCatalogsListV2"
  VERSION = "1.0.5"                        # the cataloging panel's, as it sends it

  PARALLEL = 5                             # photos on their way at once (R2 → Meesho), as a browser tab would
  CHUNK = 60                               # photos per run; the next run carries on (a worker thread isn't held)
  # Meesho's sheet, often made in seconds, is looked for every 2 s for the first half minute by the run
  # itself — a run booked for later starts up to ~10 s late (Sidekiq reads its schedule every 5 s or so).
  # After that a run is booked for each look, every 10 s: about six minutes in all.
  QUICK_EVERY = 2
  QUICK_LOOKS = 15
  POLL_EVERY = 10
  POLL_TIMES = 48
  RETRY_WAITS = [2, 5].freeze              # a call Meesho answered with a temporary problem: asked again after these
  STATUS_EVERY = 180                       # Meesho's check of an uploaded sheet, read every 3 minutes…
  STATUS_TIMES = 20                        # …for an hour
  UPLOAD_WAIT = 120                        # seconds Meesho is given to answer a sheet's upload
  LOOK_EVERY = 60                          # a sheet whose upload had no clear answer: looked for in Meesho's
  LOOKS = 6                                # uploads every minute, six times, before it's said it isn't there
  MAX_PHOTO = 10 * 1024 * 1024
  # Meesho's check of an uploaded sheet is over once its status reads like this (read until then).
  DONE = /success|complete|done|live|approv|pass|fail|reject|error|invalid|cancel/i
  EMAIL = /\A[^@\s"]+@[^@\s"]+\.[a-z]{2,}\z/i

  STEPS = %w[categories prefill poll upload status].freeze
  # A photo upload Meesho answered like this is asked again, after a moment.
  TEMPORARY = /HTTP (5\d\d|429|408)|Could not reach Meesho|timeout|temporar|try again|something went wrong/i

  # Meesho's polling answer while the sheet asked for has no status yet.
  NOT_YET = /unknown file status/i

  class Problem < StandardError; end

  def perform(account_id, run_id, step, record_id = nil, attempt = 0)
    return unless STEPS.include?(step)
    @account = MeeshoAccount.find_by(id: account_id)
    @run = MeeshoSyncRun.find_by(id: run_id) if run_id
    return unless @account
    @run&.start!
    @client = @account.cookies.present? ? MeeshoClient.new(@account) : MeeshoLoginJob.login!(@account)
    message = MeeshoClient.keep_open { send("do_#{step}", record_id, attempt.to_i) }
    @run&.finish!(true, message) unless message == :continues
  rescue Problem, MeeshoClient::AuthError, MeeshoClient::RequestError, SecretBox::NotConfigured => e
    failed(step, record_id, e.message)
  rescue StandardError => e
    Sidekiq.logger.error("MeeshoCatalogJob #{account_id} #{step}: #{e.class}: #{e.message}")
    failed(step, record_id, "Unexpected error (#{e.class.name.demodulize}) — check Catalog Uploads on the Meesho panel.")
  ensure
    if @client && @account
      @account.cookies = @client.cookies
      @account.save!
    end
  end

  private

  # ── categories ──────────────────────────────────────────────────────────────────────────────────
  def do_categories(_id, _attempt)
    sid = @account.supplier_id
    tree = call(:get, TREE, params: { supplier_enabled: true, bulk_upload_enabled: true, supplier_id: sid })
    keep_snapshot("catalog_category_tree", tree.body)
    begin
      keep_snapshot("catalog_your_categories", call(:get, YOURS, params: { supplier_id: sid, file_type: "CATALOG_UPLOAD" }).body)
    rescue MeeshoClient::RequestError => e
      Sidekiq.logger.warn("MeeshoCatalogJob #{@account.id}: your categories: #{e.message}")
    end
    "Meesho's categories read."
  end

  # ── prefill ─────────────────────────────────────────────────────────────────────────────────────
  # The photos go up CHUNK at a time — a run per chunk — then Meesho is asked for the sheet and "poll"
  # runs look for it. Every run carries the same sync run; it's finished by the run that ends it.
  def do_prefill(upload_id, _attempt)
    up = MeeshoCatalogUpload.find(upload_id)
    return "Already #{up.status.downcase}." unless up.status == "PREFILLING"
    return "Superseded — Try again started it afresh." if superseded?(up)
    total = Array(up.image_urls).size
    links = Array(up.meesho_images).dup
    todo = (0...total).reject { |i| links[i].present? }.first(CHUNK)
    unless todo.empty?
      send_photos(up, links, todo)
      if links.count(&:present?) < total
        self.class.perform_async(@account.id, @run&.id, "prefill", up.id, 0)
        return :continues
      end
    end

    sid = @account.supplier_id.to_i
    # A sheet Meesho made earlier and nobody took is acknowledged first — it's not taken for this one.
    old = sheet_url(call(:post, POLL, body: { supplier_id: sid, sscat_id: up.sscat_id }).body) rescue nil
    acknowledge(up) if old
    rows = links.each_with_index.map { |link, i| { front_image_url: link, group_id: 1, row_number: i + 2 } }
    asked = call(:post, PREFILL, body: { user_id: login_email, supplier_id: sid, sscat_id: up.sscat_id, scale_id: 1,
                                         prefill_requests: rows, is_npp_variant: true }).body
    # The sheet is asked for by the id Meesho gave this request — one of our own making is refused
    # ("HTTP 400 — Unknown file status").
    request_id = value_of(asked, /\Arequest_?id\z/i).to_s
    raise Problem, "Meesho took the photos but gave no request id for the sheet — #{said(asked) || 'Try again'}" if request_id.blank?
    call(:post, GENERATE, body: { supplier_id: sid, sub_sub_category_id: up.sscat_id, scale_id: 1,
                                  request_id: request_id, source: "EXTERNAL", wdrp_enabled: true })
    up.update!(message: "Meesho is making the sheet…", template_url: old.to_s)  # the old link, never taken
    sleep QUICK_EVERY
    look_for_sheet(up, 0)
  end

  def do_poll(upload_id, attempt)
    up = MeeshoCatalogUpload.find(upload_id)
    return "Already #{up.status.downcase}." unless up.status == "PREFILLING"
    return "Superseded — Try again started it afresh." if superseded?(up)
    look_for_sheet(up, attempt)
  end

  def look_for_sheet(up, attempt)
    until (url = made_sheet(up))
      attempt += 1
      raise Problem, "Meesho hadn't made the sheet after six minutes — Try again." if attempt >= POLL_TIMES
      up.update!(message: "Meesho is making the sheet… (#{attempt})")
      if attempt >= QUICK_LOOKS
        self.class.perform_in(POLL_EVERY, @account.id, @run&.id, "poll", up.id, attempt)
        return :continues
      end
      sleep QUICK_EVERY
    end

    data = fetch(url, limit: 30 * 1024 * 1024)
    n = Array(up.meesho_images).size
    up.update!(status: "READY", template_url: url, template_file: data,
               message: "Meesho's sheet is ready — #{n} photo#{'s' unless n == 1}.")
    acknowledge(up)                          # after it's kept: Bulk Listing opens it without waiting for this
    up.message
  end

  # The link of the sheet asked for, once Meesho has made it; nil while it hasn't.
  def made_sheet(up)
    sid = @account.supplier_id.to_i
    body = begin
      call(:post, POLL, body: { supplier_id: sid, sscat_id: up.sscat_id }).body
    rescue MeeshoClient::RequestError => e
      # Meesho answers "400 — Unknown file status" until the sheet asked for has a status of its own (the
      # first seconds after it's asked for), and now and then a 5xx: neither is a failure — looked at again.
      raise unless e.message.match?(NOT_YET) || e.message.match?(TEMPORARY)
      {}
    end
    url = sheet_url(body)
    url = nil if url.present? && url == up.template_url
    raise Problem, "Meesho couldn't make the sheet — #{said(body) || 'it reported a failure'}" if !url && failed_body?(body)
    url
  end

  # Try again queues a new run for the upload; a step of an earlier run still waiting (the worker was busy)
  # then does nothing — two runs uploading the same photos side by side made a muddle of both.
  def superseded?(up)
    return false unless @run
    MeeshoSyncRun.where(account_id: @account.id, kind: "CATALOG").where("id > ?", @run.id).order(id: :desc).limit(50)
                 .any? { |r| r.result.is_a?(Hash) && r.result["step"] == "prefill" && r.result["record_id"].to_i == up.id }
  end

  def acknowledge(up)
    call(:post, ACK, body: { supplier_id: @account.supplier_id.to_i, sscat_id: up.sscat_id })
  rescue MeeshoClient::RequestError, MeeshoClient::AuthError => e
    Sidekiq.logger.warn("MeeshoCatalogJob #{@account.id}: acknowledging the sheet: #{e.message}")
  end

  # These photos of ours (R2) to Meesho, PARALLEL at a time; each one's link is kept as it comes, so a run
  # that fails part-way doesn't send them again. A session that lapsed is logged in again once — here, not in
  # the threads (five would each log in, and they don't touch the database).
  def send_photos(up, links, todo)
    relogged = false
    begin
      each_photo_sent(up.image_urls, todo.reject { |i| links[i].present? }) do |sent|
        sent.each { |i, link| links[i] = link }
        up.update!(meesho_images: links, message: "Photos uploaded to Meesho: #{links.count(&:present?)} of #{up.image_urls.size}…")
      end
    rescue MeeshoClient::AuthError
      raise if relogged
      relogged = true
      @client = MeeshoLoginJob.login!(@account)
      retry
    end
  end

  # Yields [[row, link], …] as photos arrive; raises the first problem once the ones on their way are in.
  def each_photo_sent(urls, rows)
    waiting = Queue.new
    rows.each { |i| waiting << i }
    done = Queue.new
    threads = Array.new([PARALLEL, rows.size].min) do
      Thread.new do
        MeeshoClient.keep_open do
          while (i = (waiting.pop(true) rescue nil))
            done << [i, upload_photo(fetch(urls[i], limit: MAX_PHOTO), urls[i], i)]
          end
        end
      rescue StandardError => e
        waiting.clear                          # no new ones once one has failed
        done << e
      ensure
        done << :over
      end
    end
    going = threads.size
    problem = nil
    while going.positive?
      batch = [done.pop]
      batch << done.pop until done.empty?
      going -= batch.count(:over)
      problem ||= batch.find { |x| x.is_a?(StandardError) }
      sent = batch.grep(Array)
      yield sent if sent.any?
    end
    raise problem if problem
  ensure
    threads&.each(&:kill)                      # the worker is stopping, or keeping a link failed
  end

  # One photo of ours to Meesho, as the panel uploads it: its link on Meesho.
  def upload_photo(data, url, i)
    name = File.basename(URI(url).path).presence || "photo-#{i + 1}.jpg"
    type = { ".png" => "image/png", ".webp" => "image/webp" }.fetch(File.extname(name).downcase, "image/jpeg")
    body = with_retry do
      call(:form, IMAGE, relogin: false, fields: [["file", { filename: name, content_type: type, data: data }], ["data", "undefined"]]).body
    end
    strings(body).find { |s| s.match?(%r{\Ahttps?://\S+\z}) } ||
      raise(Problem, "Meesho took photo #{i + 1} but gave no link for it — #{said(body) || 'no answer'}")
  end

  # ── upload / status ────────────────────────────────────────────────────────────────────────────
  def do_upload(submission_id, _attempt)
    sub = MeeshoCatalogSubmission.find(submission_id)
    return "Already #{sub.status.downcase}." unless sub.status == "QUEUED"
    filename, data = sub.sheet
    raise Problem, "the sheet is no longer there" if data.blank?
    sub.update!(status: "UPLOADING", message: "Sending the sheet to Meesho…")
    begin
      body = call(:form, UPLOAD, timeout: UPLOAD_WAIT, fields: [
        ["file", { filename: filename.presence || "catalog.xlsx", data: data,
                   content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
        ["supplier_id", @account.supplier_id.to_s], ["sub_sub_category_id", sub.sscat_id.to_s],
        ["uploaded_by", login_email], ["uploaded_by_supplier", "true"], ["parent_file_ref_id", "null"],
      ]).body
    rescue MeeshoClient::RequestError => e
      raise unless e.message.match?(TEMPORARY)
      # Meesho's gateway gives up (502/504, or no answer in time) while Meesho is still taking a sheet in —
      # it then turns up in its list of uploads. Looked for there: not called failed, and never sent twice.
      sub.update!(message: "Meesho was slow to answer (#{e.message.truncate(80)}) — looking for the sheet in its uploads…")
      self.class.perform_in(LOOK_EVERY, @account.id, nil, "status", sub.id, 0)
      return "Meesho was slow to answer — looking for the sheet in its uploads."
    end
    raise Problem, "Meesho refused the sheet — #{said(body)}" if failed_body?(body)
    ref = value_of(body, /file_?ref_?id|ref_?id/i).to_s
    sub.update!(status: "UPLOADED", file_ref_id: ref, meesho_result: body.is_a?(Hash) ? body : nil,
                message: "Uploaded to Meesho — waiting for its check of the sheet.")
    self.class.perform_in(60, @account.id, nil, "status", sub.id, 0)
    "Sheet uploaded to Meesho#{" (file #{ref})" if ref.present?}."
  end

  # Meesho's list of uploaded sheets, read for this one: its check's result once it's done — or, when the
  # upload had no clear answer (still UPLOADING), whether Meesho got the sheet at all.
  def do_status(submission_id, attempt)
    sub = MeeshoCatalogSubmission.find(submission_id)
    unsure = sub.status == "UPLOADING"
    begin
      body = call(:post, LIST, body: { offset: 0, limit: 20, supplier_id: @account.supplier_id.to_i, file_status: "ALL",
                                       file_ref_id: nil, category_ids: [] }).body
    rescue MeeshoClient::RequestError => e
      raise unless e.message.match?(TEMPORARY)
      return look_again(sub, attempt, unsure, "Meesho's list didn't answer (#{e.message.truncate(60)})")
    end
    # Each uploaded file is a hash with its own file id — not the answer's wrappers, which hold them all.
    entries = hashes(body).select { |h| h.any? { |k, v| k.to_s.match?(/\Afile_?ref_?id\z/i) && v.present? && !v.is_a?(Enumerable) } }
    entry = entries.find { |h| sub.file_ref_id.present? && value_of(h, /file_?ref_?id/i).to_s == sub.file_ref_id } ||
            (named(entries, sub) if sub.file_ref_id.blank?) ||
            (entries.first if sub.file_ref_id.blank? && !unsure)
    if entry
      state = value_of(entry, /\A(file_)?status\z/i).to_s
      sub.update!(status: "UPLOADED", meesho_status: state.truncate(100), meesho_result: entry,
                  file_ref_id: sub.file_ref_id.presence || value_of(entry, /file_?ref_?id/i).to_s,
                  message: "Meesho: #{state.presence || 'uploaded'}")
    elsif unsure
      return look_again(sub, attempt, true, "Not in Meesho's uploads yet")
    end
    state = sub.meesho_status.to_s
    still = entry.nil? || !state.match?(DONE)
    self.class.perform_in(STATUS_EVERY, @account.id, nil, "status", sub.id, attempt + 1) if still && attempt + 1 < STATUS_TIMES
    sub.message
  end

  # Looked at again in a while — a sheet whose upload had no clear answer only a few times, then it's said
  # plainly that Meesho doesn't show it (Submit again then sends it afresh).
  def look_again(sub, attempt, unsure, why)
    if unsure && attempt + 1 >= LOOKS
      sub.update!(status: "FAILED", message: "Not uploaded — Meesho gave no clear answer and its uploads don't show " \
                                             "the sheet. Check Catalog Uploads on the Meesho panel, then Submit again.")
      return sub.message
    end
    if attempt + 1 < STATUS_TIMES
      self.class.perform_in(unsure ? LOOK_EVERY : STATUS_EVERY, @account.id, nil, "status", sub.id, attempt + 1)
    end
    sub.update!(message: "#{why} — looking again shortly…") if unsure
    "#{why} — looking again."
  end

  # This sheet among Meesho's uploads by its file name, when Meesho gave no file id for it.
  def named(entries, sub)
    name = sub.sheet&.first.to_s.downcase
    return nil if name.blank?
    entries.find { |h| strings(h).any? { |s| s.to_s.downcase == name || File.basename(s.to_s.split("?").first.to_s).downcase == name } }
  end

  # ── Meesho ─────────────────────────────────────────────────────────────────────────────────────
  def headers
    { "identifier" => @account.supplier_identifier, "supplier-id" => @account.supplier_id.to_s,
      "client-package-version" => VERSION,
      "referer" => "#{MeeshoClient::BASE}/panel/v3/new/cataloging/#{@account.supplier_identifier}/catalogs/bulk/add" }
  end

  def call(kind, path, params: {}, body: {}, fields: [], timeout: MeeshoClient::TIMEOUT, relogin: true)
    attempt = lambda do
      case kind
      when :get then @client.get(path, params: params, headers: headers)
      when :form then @client.post_form(path, fields, headers: headers, timeout: timeout)
      else @client.post(path, body: body, headers: headers)
      end
    end
    begin
      attempt.call
    rescue MeeshoClient::AuthError
      raise unless relogin
      @client = MeeshoLoginJob.login!(@account)
      attempt.call
    end
  rescue MeeshoClient::RequestError => e
    # Which of Meesho's calls answered so, named — "HTTP 400" alone doesn't say which step refused.
    raise e if e.message.include?(" [")
    raise MeeshoClient::RequestError, "#{e.message} [#{File.basename(path)}]"
  end

  def with_retry
    tries = 0
    begin
      yield
    rescue MeeshoClient::RequestError => e
      raise unless e.message.match?(TEMPORARY) && tries < RETRY_WAITS.size
      sleep RETRY_WAITS[tries]
      tries += 1
      retry
    end
  end

  # The address the account logs in to Meesho with — the panel sends it as the uploader. Read from the
  # panel's own supplier data; MEESHO_CATALOG_EMAIL when Meesho doesn't give one.
  def login_email
    @login_email ||= begin
      body = call(:post, PREFETCH, body: { identifier: @account.supplier_identifier }).body
      strings(body).find { |s| s.match?(EMAIL) }
    rescue MeeshoClient::RequestError
      nil
    end || ENV["MEESHO_CATALOG_EMAIL"].presence ||
      raise(Problem, "Meesho didn't say which email this account logs in with — set MEESHO_CATALOG_EMAIL on the server")
  end

  def keep_snapshot(endpoint, payload)
    MeeshoSyncSnapshot.find_or_initialize_by(account_id: @account.id, endpoint: endpoint)
                      .update!(http_status: 200, payload: payload, fetched_at: Time.current)
  end

  # The made sheet's link in Meesho's polling answer: a link that isn't one of the photos.
  def sheet_url(body)
    links = strings(body).select { |s| s.match?(%r{\Ahttps?://\S+\z}) }
    links.find { |s| s.match?(/\.xlsx?(\?|\z)/i) } || links.find { |s| s.match?(/template|prefill|download|excel|sheet/i) }
  end

  def failed_body?(body)
    return false unless body.is_a?(Hash)
    body["success"] == false || hashes(body).any? { |h| value_of(h, /\A(status|state|file_status)\z/i).to_s.match?(/fail|error|reject/i) }
  end

  def said(body)
    return body.to_s.truncate(200).presence unless body.is_a?(Hash)
    (value_of(body, /\A(message|msg|error|errorMessage|status_message)\z/i) || "").to_s.truncate(200).presence
  end

  # ── reading answers of unknown shape ──────────────────────────────────────────────────────────
  def strings(x, out = [])
    case x
    when String then out << x
    when Hash then x.each_value { |v| strings(v, out) }
    when Array then x.each { |v| strings(v, out) }
    end
    out
  end

  def hashes(x, out = [])
    case x
    when Hash then out << x
                   x.each_value { |v| hashes(v, out) }
    when Array then x.each { |v| hashes(v, out) }
    end
    out
  end

  # The first value (not a Hash/Array) under a key matching `key`, searching depth-first.
  def value_of(x, key)
    hashes(x).each do |h|
      h.each { |k, v| return v if k.to_s.match?(key) && !v.is_a?(Hash) && !v.is_a?(Array) && v.present? }
    end
    nil
  end

  # A file at a link of ours or Meesho's (redirects followed) — never sending Meesho's cookies elsewhere.
  def fetch(url, limit:, hops: 3)
    uri = URI(url)
    res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https", open_timeout: 20, read_timeout: 60) do |http|
      http.request(Net::HTTP::Get.new(uri, "user-agent" => MeeshoClient::USER_AGENT))
    end
    return fetch(URI.join(url, res["location"]).to_s, limit: limit, hops: hops - 1) if res.is_a?(Net::HTTPRedirection) && hops.positive?
    raise Problem, "couldn't download #{uri.host}#{uri.path.truncate(60)} (HTTP #{res.code})" unless res.is_a?(Net::HTTPSuccess)
    raise Problem, "#{File.basename(uri.path)} is too big (#{res.body.bytesize / 1024 / 1024} MB)" if res.body.bytesize > limit
    res.body
  rescue Net::OpenTimeout, Net::ReadTimeout, SocketError, Errno::ECONNREFUSED, OpenSSL::SSL::SSLError => e
    raise Problem, "couldn't download #{URI(url).host} (#{e.class.name.demodulize})"
  end

  def failed(step, record_id, message)
    case step
    when "prefill", "poll"
      MeeshoCatalogUpload.where(id: record_id).update_all(status: "FAILED", message: "Not done — #{message}".truncate(2000),
                                                           updated_at: Time.current)
    when "upload"
      MeeshoCatalogSubmission.where(id: record_id).update_all(status: "FAILED", message: "Not uploaded — #{message}".truncate(2000),
                                                               updated_at: Time.current)
    when "status"   # only a sheet still being looked for; one Meesho has keeps its "Uploaded"
      MeeshoCatalogSubmission.where(id: record_id, status: "UPLOADING").update_all(
        status: "FAILED", message: "Not confirmed — #{message}. Check Catalog Uploads on the Meesho panel before sending again.".truncate(2000),
        updated_at: Time.current)
    end
    @run&.finish!(false, message)
  end
end
