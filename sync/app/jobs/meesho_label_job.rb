# Generate shipping labels on the Meesho panel for chosen Ready-to-ship orders
# — what "Download label" in the panel does: request them (reqDownloadLabelV2),
# then follow the panel's label history until Meesho has made the PDF and
# hands back its link. The link is kept on the run; Django downloads it and
# sorts the pages by parent SKU, as the Labels tab does.
# Queued by Django (Meesho Orders → Ready to ship → Generate labels). When the
# last business's labels are made, they're merged, sorted and kept (keep).
class MeeshoLabelJob
  include Sidekiq::Job
  sidekiq_options queue: "critical", retry: false

  PATH = "/api/fulfillment/orders/reqDownloadLabelV2".freeze
  HISTORY_PATH = "/api/fulfillment/orders/fetchLabelDownloadHistory".freeze
  # Telling Meesho the labels were downloaded is what lets it take the next
  # label request — the panel calls it once the PDF has been downloaded.
  DOWNLOADED_PATH = "/api/fulfillment/orders/updateGroupDownloadBackendFlag".freeze
  POLL_SECONDS = 10
  POLL_TIMES = 30                                      # up to five minutes
  # Meesho answers HTTP 423 "SUPPLIER_REQUEST_LOCK_BUSY" while another request
  # of the supplier's is still going — the accept a labels run starts with,
  # usually. Wait and ask again rather than give up on the business.
  LOCK_WAITS = [30, 60, 120, 180].freeze               # seconds; about six minutes in all
  # A temporary problem on Meesho's side — a 5xx, "too many requests", a timeout, "try again" — is asked
  # again after a moment rather than failing the business's labels.
  TEMP_WAITS = [10, 30, 60].freeze
  TEMPORARY = /HTTP (5\d\d|429|408)|Could not reach Meesho|timeout|temporar|try again|something went wrong/i
  # A request Meesho failed, or made only some of: the orders of it still without a label are asked for
  # again on their own (depth 1) — the ones it did label aren't asked again — and, failing again, in two
  # halves (depth 2), so one order Meesho can't label doesn't hold back the others. Each retry is its own
  # run in the same batch: its labels go into the same PDF.
  RETRY_DEPTH = 2

  # Returns how many labels it (with its retries) made.
  def perform(account_id, run_id, groups, depth = 0)
    account = MeeshoAccount.find_by(id: account_id)
    run = MeeshoSyncRun.find_by(id: run_id)
    return 0 unless account && run
    run.start!
    begin
      client = account.cookies.present? ? MeeshoClient.new(account) : MeeshoLoginJob.login!(account)
      before = begin
        ids(history(client, account))
      rescue MeeshoClient::AuthError
        client = MeeshoLoginJob.login!(account)
        ids(history(client, account))
      end
      res = request_labels(client, account, groups)
      outcome = follow(client, account, before, MeeshoAcceptJob.request_id(res.body))
      account.cookies = client.cookies
      account.save!
      # Kept alongside what Django put there (the batch several businesses' runs share).
      run.update!(result: (run.result || {}).merge(outcome[:result])) if outcome[:result]
      run.finish!(outcome[:ok], outcome[:message], records: outcome.dig(:result, "success") || groups.sum { |g| Array(g["sub_order_ids"]).size })
    rescue MeeshoClient::AuthError, MeeshoClient::RequestError, SecretBox::NotConfigured => e
      run.finish!(false, "Labels not generated — #{e.message}")
    rescue StandardError => e
      Sidekiq.logger.error("MeeshoLabelJob #{account_id}: #{e.class}: #{e.message}")
      run.finish!(false, "Unexpected error (#{e.class.name.demodulize}) — check Ready to ship on the Meesho panel.")
    ensure
      # Their label status has changed: pull the tabs again.
      MeeshoSyncJob.perform_async(account.id, nil, MeeshoSyncRun::TRIGGER_MANUAL) if account
    end
    run.reload
    made = run.status == "OK" ? run.records.to_i : 0
    made += retry_rest(account, run, groups, depth) if depth < RETRY_DEPTH && retry?(run)
    keep(run) if depth.zero?
    made
  end

  # Meesho answered about the request and some or all of it wasn't labelled. Not one Meesho hasn't
  # finished (it may still — recover picks it up), nor one that never reached Meesho.
  def retry?(run)
    x = run.result || {}
    x["request_failed"].present? || (x["label_url"].present? && x["success"].to_i < x["total"].to_i)
  end

  # The orders of `groups` still without a label in Ready to ship, asked for again: whole the first time,
  # then in two halves. How many labels that made.
  def retry_rest(account, run, groups, depth)
    rest = self.class.unlabelled(account, groups)
    return 0 if rest.empty?
    parts = depth.zero? || rest.size == 1 ? [rest] : rest.each_slice((rest.size / 2.0).ceil).to_a
    Sidekiq.logger.info("MeeshoLabelJob #{account.id}: run #{run.id} left #{rest.sum { |g| g["sub_order_ids"].size }} " \
                        "without a label — asking again#{" in #{parts.size} parts" if parts.size > 1}")
    parts.sum do |part|
      n = part.sum { |g| g["sub_order_ids"].size }
      child = account.runs.create!(kind: "LABELS", trigger: run.trigger, status: "QUEUED", records: n,
                                   result: { "batch" => (run.result || {})["batch"], "retry_of" => run.id }.compact,
                                   message: "Labels again for #{n} order#{'s' unless n == 1} Meesho didn't label…")
      self.class.new.perform(account.id, child.id, part, depth + 1).to_i
    end
  end

  # `groups` cut down to the sub-orders still in Ready to ship without a label, read fresh. [] when the
  # orders can't be read (the automatic run's retries carry on from there).
  def self.unlabelled(account, groups)
    MeeshoSyncJob.new.perform(account.id, nil, MeeshoSyncRun::TRIGGER_MANUAL)
    waiting = MeeshoAutoLabelsJob.rows(account, "orders_ready_to_ship")
                                 .select { |r| MeeshoAutoLabelsJob::NOT_DOWNLOADED.include?(r["label"]) }
                                 .map { |r| r["sub_order_id"] }.to_set
    groups.filter_map do |g|
      ids = Array(g["sub_order_ids"]).select { |id| waiting.include?(id) }
      g.merge("sub_order_ids" => ids) if ids.any?
    end
  rescue StandardError => e
    Sidekiq.logger.warn("MeeshoLabelJob #{account.id}: reading the orders to label again: #{e.class}: #{e.message}")
    []
  end

  # A Generate from Meesho Orders: once every business's labels in it are made,
  # Django merges, sorts and keeps them — into the labels table (Order Scan's
  # list for the day, the packed count) and "Latest labels" — without waiting
  # for someone to press Download. Automatic runs keep theirs themselves.
  def keep(run)
    batch = (run.reload.result || {})["batch"]
    return unless run.trigger == MeeshoSyncRun::TRIGGER_MANUAL && batch.present? && run.result["label_url"].present?
    siblings = MeeshoSyncRun.where(kind: run.kind).where("queued_at > ?", 1.day.ago).select { |r| (r.result || {})["batch"] == batch }
    return if siblings.any? { |r| %w[QUEUED RUNNING].include?(r.status) }   # the last one to finish does it
    DjangoCommand.run("meesho_save_labels", "--batch", batch, "--trigger", "MANUAL")
  rescue DjangoCommand::Failed => e
    Sidekiq.logger.error("MeeshoLabelJob: keeping labels #{batch}: #{e.message}")
  end

  # Requests Meesho hadn't finished when we stopped waiting (the last day and a half): their labels may be
  # made since. Not those since made again another way (superseded), or that Meesho said failed.
  RECOVER_HOURS = 36

  def self.late_runs(account)
    MeeshoSyncRun.where(account_id: account.id, kind: "LABELS").where("queued_at > ?", RECOVER_HOURS.hours.ago)
                 .where.not(status: %w[QUEUED RUNNING]).select do |r|
      x = r.result || {}
      x["request_id"].present? && x["label_url"].blank? && !x["superseded"] && !x["request_failed"]
    end
  end

  # Look up the late requests in Meesho's label history: one finished since gets its link (and is marked
  # downloaded, as the panel would), so Django takes its labels into the next PDF. Returns how many.
  def recover(account)
    runs = self.class.late_runs(account)
    return 0 if runs.empty?
    client = account.cookies.present? ? MeeshoClient.new(account) : MeeshoLoginJob.login!(account)
    list = entries(history(client, account)).index_by { |e| e["request_id"] }
    found = 0
    runs.each do |run|
      e = list[run.result["request_id"]]
      next unless e
      if e["status"].to_s.upcase.include?("FAIL")
        run.update!(result: run.result.merge("request_failed" => true))
        next
      end
      next unless e["label_url"].present? && e["progress_percent"].to_i >= 100
      success, total = e["success_suborder_count"].to_i, e["total_suborder_count"].to_i
      flagged = mark_downloaded(client, account, e["request_id"])
      run.update!(status: success.positive? ? "OK" : "FAILED", records: success,
                  message: "Labels ready — #{success} of #{total}, made by Meesho after the wait; they come with the next labels.",
                  result: run.result.merge("label_url" => e["label_url"], "success" => success, "total" => total,
                                           "flagged" => flagged, "recovered" => true))
      found += 1
    end
    account.cookies = client.cookies
    account.save!
    found
  end

  def self.body(account, groups)
    { supplier_details: { id: account.supplier_id.to_i, identifier: account.supplier_identifier, name: account.supplier_name },
      identifier: account.supplier_identifier, enable_hold: true, include_all: false,
      current_status: 1, requested_status: 101, max_transitions: 2000, filter: {},
      groups: groups.map { |g| { grouping_key: g["grouping_key"], sub_order_ids: Array(g["sub_order_ids"]), shipment_type: g["shipment_type"] || "forward" } },
      child_supplier_identifier: nil, child_supplier_id: nil }
  end

  def self.headers(account)
    # The panel's version for its label calls (as the browser sends them).
    { "identifier" => account.supplier_identifier, "client-package-version" => "1.0.11", "content-type" => "application/json",
      "referer" => "https://supplier.meesho.com/panel/v3/new/fulfillment/#{account.supplier_identifier}/orders/ready-to-ship" }
  end

  def self.no_wait?
    Rails.env.test?
  end

  def self.lock_busy?(error)
    error.message.include?("HTTP 423") || error.message.include?("LOCK_BUSY")
  end

  def self.temporary?(error)
    error.message.match?(TEMPORARY)
  end

  private

  def request_labels(client, account, groups)
    waits = LOCK_WAITS.dup
    temp = TEMP_WAITS.dup
    begin
      client.post(PATH, body: self.class.body(account, groups), headers: self.class.headers(account))
    rescue MeeshoClient::RequestError => e
      wait = if self.class.lock_busy?(e) then waits.shift
             elsif self.class.temporary?(e) then temp.shift
             end
      raise unless wait
      Sidekiq.logger.info("MeeshoLabelJob #{account.id}: #{e.message.truncate(120)} — asking again in #{wait}s")
      sleep(wait) unless self.class.no_wait?
      retry
    end
  end

  def history(client, account)
    client.post(HISTORY_PATH, body: { supplier_id: account.supplier_id.to_i, identifier: account.supplier_identifier,
                                      child_supplier_identifier: nil, child_supplier_id: nil },
                headers: self.class.headers(account))
  end

  # The link is in hand (it stays valid for days), so the request is marked
  # downloaded now — otherwise Meesho holds back the next one. A failure here
  # doesn't lose the labels; it is reported on the run.
  def mark_downloaded(client, account, request_id)
    return false if request_id.blank?
    client.post(DOWNLOADED_PATH, body: { supplier_id: account.supplier_id.to_i, identifier: account.supplier_identifier,
                                         request_id: request_id, child_supplier_identifier: nil, child_supplier_id: nil },
                headers: self.class.headers(account))
    true
  rescue MeeshoClient::AuthError, MeeshoClient::RequestError => e
    Sidekiq.logger.warn("MeeshoLabelJob #{account.id}: marking #{request_id} downloaded failed: #{e.message}")
    false
  end

  def entries(res)
    res.body.is_a?(Hash) ? Array(res.body["data"]).select { |e| e.is_a?(Hash) } : []
  end

  def ids(res)
    entries(res).map { |e| e["request_id"] }.compact.to_set
  end

  # Follow the label history until our request has its PDF. Ours is the one
  # with the id Meesho answered with, else the one that wasn't there before.
  def follow(client, account, before, request_id)
    last = nil
    POLL_TIMES.times do |i|
      sleep(POLL_SECONDS) unless i.zero? || self.class.no_wait?
      list = entries(history(client, account))
      mine = list.find { |e| request_id && e["request_id"] == request_id } ||
             list.find { |e| e["request_id"].present? && !before.include?(e["request_id"]) }
      next unless mine
      last = mine
      status = mine["status"].to_s.upcase
      if status.include?("FAIL")
        return { ok: false, message: "Meesho couldn't make the labels: #{mine["status_message"].presence || status}.",
                 result: { "request_id" => mine["request_id"], "request_failed" => true } }
      end
      next unless mine["label_url"].present? && mine["progress_percent"].to_i >= 100
      success, total = mine["success_suborder_count"].to_i, mine["total_suborder_count"].to_i
      flagged = mark_downloaded(client, account, mine["request_id"])
      result = { "label_url" => mine["label_url"], "success" => success, "total" => total, "request_id" => mine["request_id"],
                 "flagged" => flagged }
      msg = "Labels ready — #{success} of #{total} order#{total == 1 ? "" : "s"}." +
            (success < total ? " #{total - success} could not be labelled; check them on the Meesho panel." : "") +
            (flagged ? "" : " Meesho wasn't told they were downloaded — if the next label request is refused, download these once on the panel.")
      return { ok: success.positive?, message: msg, result: result }
    end
    pct = last ? last["progress_percent"].to_i : nil
    # The request is kept: Meesho may finish it later, and the next run picks its labels up (recover).
    id = last&.dig("request_id") || request_id
    { ok: false, message: "Meesho hasn't finished the labels#{pct ? " (#{pct}% when last checked)" : ""} — they're picked up when it does.",
      result: id ? { "request_id" => id } : nil }
  end
end
