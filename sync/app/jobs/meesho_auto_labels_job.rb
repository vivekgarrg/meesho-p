require "sidekiq/api"                                  # WorkSet: whether the lock's run is still going

# The Meesho automation, as set on Meesho → Settings
# (MeeshoAutoSetting; MeeshoScheduleJob queues it), for every connected account:
#
#   "accept": accept every Pending order — every N minutes.
#   "labels": accept, then have Meesho make the labels of every Ready-to-ship
#             order whose label isn't downloaded yet — at each label time. They
#             share one batch; Django (meesho_save_labels) merges them into one
#             PDF sorted by parent SKU and keeps it for Meesho Orders' "Latest
#             labels" (Print / Download), since Meesho's own link expires.
#
# The same steps an admin takes on Meesho Orders (Accept, then Generate
# labels), with the same jobs — and one run at a time (a labels run that finds
# an accept still going waits a minute).
#
# A labels run goes business by business through each step before the next,
# so the one PDF has every business's labels:
#   1. accept every business's pending orders;
#   2. wait (re-reading, up to WAIT_MAX) until each business's just-accepted
#      orders are in Ready to ship — Meesho takes a moment to move them, and
#      labelling straight away found nothing ("accept & print together");
#   3. make every business's labels; one that comes back short is tried again;
#   4. only then merge, sort and send — saying which business, if any, is
#      missing and why (a business whose Meesho login has lapsed is named too).
#   5. every label made reaches Labels and a PDF: Django takes in, with this run's, the labels of earlier
#      runs that never got there (a PDF that wouldn't download, a keep that failed, a request Meesho
#      finished after the wait — looked up in its label history) and checks each against the labels table;
#      while any is still waiting, a retry follows;
#   6. labels still not made by the label time are said in the message; the
#      next label time's run makes them (it labels every order not downloaded
#      yet). "labels_retry" is only run by hand now — nothing is tried again
#      after a label time by itself.
#
# On time: a label time's run starts MeeshoAutoSetting::LEAD (15 minutes) before
# it (8:00 → 7:45) and has until a minute before it to get every label — the
# only time labels are tried again:
#   · a request Meesho fails for the moment (5xx, timeout, "try again") is asked
#     again (MeeshoLabelJob); labels still not made are asked for again, and
#     after two whole tries in smaller and smaller batches of orders
#     (SPLITS) — one batch Meesho can't make doesn't hold back the others;
#   · TOPUP (5 minutes) before the time a second round accepts and labels the
#     orders that came in since;
#   · at the label time itself ("send", booked by the scheduler when the run
#     starts, so it never depends on the run finishing) every label made by
#     then is merged and sent. Nothing is tried again after the time: labels
#     not made are said, and the next label time's run makes them. A round
#     still going at the time sends what it makes the moment it's done.
#
# The automation starts switched off: a development copy of the worker, logged
# in to the same Meesho accounts but with its own database, does nothing until
# someone switches it on there.
class MeeshoAutoLabelsJob
  include Sidekiq::Job
  sidekiq_options queue: "critical", retry: false      # never accept or send twice by itself

  CHUNK = 500                                          # orders per accept / label request
  NOT_DOWNLOADED = [false, "Not Downloaded"].freeze

  STEPS = %w[accept labels labels_retry send].freeze
  WAIT_STEP = 20                                       # seconds between looks for the just-accepted orders,
  WAIT_MAX = 180                                       # and how long to keep looking
  RETRY_WAIT = 45                                      # between tries at a business's labels within a run
  SPLITS = [50, 10, 1].freeze                          # after two whole tries: batches of this many orders
  TRIES = 2 + SPLITS.size                              # tries at a business's labels in one round, at most
  SEND_MARGIN = 60                                     # seconds before the label time the work stops
  MIN_WORK = 4 * 60                                    # a run already late still gets this long to make the labels
  TOPUP = 5 * 60                                       # seconds before the label time: orders since, labelled too
  RETRY_EVERY = 5 * 60                                 # "labels_retry" (by hand): kept for its messages
  RETRY_MAX = 12
  LOCK_KEY = "meesho_auto:lock".freeze
  LOCK_TTL = 45 * 60
  STATE_TTL = 24 * 3600                                # a booked batch's rounds' lines, kept for its send

  def self.batch_name(at = Time.current)
    "auto-#{at.in_time_zone('Asia/Kolkata').strftime('%Y%m%d-%H%M')}-#{SecureRandom.hex(3)}"
  end

  def self.enabled?
    MeeshoAutoSetting.current&.enabled || false
  end

  # step: "accept" (accept only), "labels" (accept, then make the labels — a label time's run; opts:
  # "send_at" (when they're sent, ISO), and for its second round "batch", "round", "summary", "short"),
  # "send" (merge and send the batch made — at the label time) or "labels_retry" (labels not made earlier,
  # tried again — `attempt` of RETRY_MAX). force: run even with the automation off (by hand, from a console).
  # Returns one line per account saying what happened.
  def perform(step = "labels", force = false, attempt = 0, opts = {})
    raise ArgumentError, "unknown step #{step.inspect}" unless STEPS.include?(step)
    return unless force || self.class.enabled?
    opts = (opts || {}).stringify_keys
    return send_run(force, attempt, opts) if step == "send"       # needs no lock: Meesho isn't asked anything new
    unless lock
      # One run at a time: labels wait for the accept to finish; an accept just skips.
      self.class.perform_in(60, step, force, attempt, opts) unless step == "accept"
      return
    end
    @short = Array(opts["short"]).dup
    begin
      batch = opts["batch"].presence || self.class.batch_name
      case step
      when "accept"
        summary = accounts.map { |a| line(a) { accept(a)[:line] } }
      when "labels"
        send_at = opts["send_at"].present? ? Time.zone.parse(opts["send_at"]) : Time.current
        @deadline = [send_at - SEND_MARGIN, Time.current + MIN_WORK].max
        round = opts["round"].to_i.clamp(1, 2)
        lines = labels_run(batch, topup: round == 2)
        summary = round == 2 ? Array(opts["summary"]) + topup_lines(lines) : lines
        args = { "batch" => batch, "send_at" => send_at.iso8601, "summary" => summary, "short" => @short.uniq }
        if opts["booked"]
          # The send is booked at the label time: this round leaves its lines for it, and a second round
          # picks up the orders since — if there's time. Labels made after the send went are sent at once.
          save_state(batch, summary, @short.uniq)
          if round == 1 && Time.current < send_at - TOPUP
            self.class.perform_at(send_at - TOPUP, "labels", force, 0, args.merge("round" => 2, "booked" => true))
          elsif sent?(batch)
            send_late(batch, send_at)
          end
        elsif round == 1 && Time.current < send_at - TOPUP
          self.class.perform_at(send_at - TOPUP, "labels", force, 0, args.merge("round" => 2))
        elsif Time.current < send_at
          self.class.perform_at(send_at, "send", force, attempt, args)
        else
          unlock
          return send_run(force, attempt, args)
        end
      else
        summary = retry_run(batch, attempt)
        summary = finish(batch, summary, force, attempt, retry_step: true)
      end
      Sidekiq.logger.info("MeeshoAutoLabelsJob #{step}#{" #{attempt}" if attempt.positive?} #{batch}: #{summary.join(' | ')}")
      summary
    ensure
      unlock
    end
  end

  private

  # The label time: what was made since LEAD before it, merged and sent.
  def send_run(force, attempt, opts)
    batch = opts["batch"]
    state = opts["booked"] ? load_state(batch) : {}
    @short = Array(state["short"] || opts["short"]).dup
    summary = Array(state["summary"] || opts["summary"])
    if opts["booked"]
      mark_sent(batch)
      if summary.empty?
        summary = ["The labels run hadn't finished by the time — every label made so far is in this PDF; " \
                   "the rest is sent the moment it's made."]
      elsif busy?
        summary += ["⏳ Orders since are still being labelled — sent the moment they're made."]
      end
    end
    summary = finish(batch, summary, force, attempt, retry_step: false)
    Sidekiq.logger.info("MeeshoAutoLabelsJob send #{batch}: #{summary.join(' | ')}")
    summary
  end

  # Labels late requests brought in, merged, kept and sent. Nothing is tried again after the label time:
  # labels still not made are said, and the next label time's run makes them (it labels every order
  # not downloaded yet). A keep that fails is tried once more at once — the labels made must go out.
  def finish(batch, summary, _force, _attempt, retry_step:)
    recovered = recover_late
    summary += ["#{recovered} label request#{'s' unless recovered == 1} Meesho finished after the wait — included."] if recovered.positive?
    if @short.any?
      summary += ["⚠ Labels not made by the time for #{@short.uniq.size} business#{'es' unless @short.uniq.size == 1} — " \
                  "the next label time's run makes them, or generate them now on Meesho Orders."]
    end
    kept = keep(batch, summary, quiet: retry_step && recovered.zero?)
    if kept.nil?
      sleep(15) unless MeeshoLabelJob.no_wait?
      keep(batch, summary, quiet: retry_step && recovered.zero?)
    end
    summary
  end

  # The second round's lines: only businesses it accepted or labelled anything for.
  def topup_lines(lines)
    busy = lines.reject { |l| l.match?(/0 of 0 pending accepted, labels for 0 of 0/) }
    busy.empty? ? [] : ["Orders since, #{TOPUP / 60} minutes before sending:"] + busy
  end

  # Merge, sort and keep the run's labels for "Latest labels" (Django) — with earlier labels that never
  # reached Labels (label_keep). What it printed, or nil when it failed.
  def keep(batch, summary, quiet: false)
    DjangoCommand.run("meesho_save_labels", "--batch", batch, "--summary", summary.join("\n"), *(quiet ? ["--quiet-empty"] : []))
  rescue DjangoCommand::Failed => e
    Sidekiq.logger.error("MeeshoAutoLabelsJob #{batch}: keeping the labels PDF failed: #{e.message}")
    nil
  end

  # Requests Meesho finished after we stopped waiting: their links, found in its label history. How many.
  def recover_late
    accounts.sum do |a|
      MeeshoLabelJob.late_runs(a).any? ? MeeshoLabelJob.new.recover(a) : 0
    rescue StandardError => e
      Sidekiq.logger.error("MeeshoAutoLabelsJob #{a.id}: looking up late labels: #{e.class}: #{e.message}")
      0
    end
  end

  # One run at a time. A lock left by a run that's no longer going (the worker restarted mid-way — a
  # deploy) is taken over, so a label time never waits out the lock's 45 minutes.
  def lock
    return true if Sidekiq.redis { |r| r.call("SET", LOCK_KEY, jid.to_s, "NX", "EX", LOCK_TTL) } == "OK"
    holder = Sidekiq.redis { |r| r.call("GET", LOCK_KEY) }
    return false if holder.blank? || holder == jid.to_s || running?(holder)
    Sidekiq.logger.warn("MeeshoAutoLabelsJob: the lock's run (#{holder}) isn't going any more — taken over")
    Sidekiq.redis { |r| r.call("SET", LOCK_KEY, jid.to_s, "EX", LOCK_TTL) } == "OK"
  end

  def unlock
    Sidekiq.redis { |r| r.call("DEL", LOCK_KEY) }
  end

  # Whether a labels run is going now (holding the lock, and alive).
  def busy?
    holder = Sidekiq.redis { |r| r.call("GET", LOCK_KEY) }
    holder.present? && running?(holder)
  end

  def running?(holder)
    Sidekiq::WorkSet.new.any? { |_process, _thread, work| work.job.jid == holder }
  rescue StandardError
    true                                                 # can't tell: left to its TTL, as before
  end

  def state_key(batch) = "meesho_auto:batch:#{batch}"

  def save_state(batch, summary, short)
    Sidekiq.redis do |r|
      r.call("SET", state_key(batch), { "summary" => summary, "short" => short }.to_json, "EX", STATE_TTL)
    end
  end

  def load_state(batch)
    JSON.parse(Sidekiq.redis { |r| r.call("GET", state_key(batch)) } || "{}")
  rescue JSON::ParserError
    {}
  end

  def mark_sent(batch)
    Sidekiq.redis { |r| r.call("SET", "#{state_key(batch)}:sent", "1", "EX", STATE_TTL) }
  end

  def sent?(batch)
    Sidekiq.redis { |r| r.call("GET", "#{state_key(batch)}:sent") }.present?
  end

  # A round that finished after its label time's send: what it made, sent now (Django takes in every
  # label made but not kept yet). Nothing is sent when it made none.
  def send_late(batch, send_at)
    at = send_at.in_time_zone("Asia/Kolkata").strftime("%-I:%M %p")
    keep("#{batch}-late-#{SecureRandom.hex(2)}", ["Labels made after the #{at} send — sent now:"], quiet: true)
  end

  def accounts
    MeeshoAccount.where(status: MeeshoAccount::STATUS_ACTIVE).where.not(supplier_id: "").where.not(supplier_identifier: "").to_a
  end

  def account_name(account)
    Business.find_by(id: account.business_id)&.name || account.supplier_name.presence || "Account #{account.id}"
  end

  # "<business>: <what happened>" — or why it stopped; one business failing never stops the others.
  def line(account)
    "#{account_name(account)}: #{yield}"
  rescue StandardError => e
    Sidekiq.logger.error("MeeshoAutoLabelsJob #{account.id}: #{e.class}: #{e.message}")
    "#{account_name(account)}: stopped — #{e.message.truncate(200)}"
  end

  # The labels run, step by step across every business (see the top of the file).
  def labels_run(batch, topup: false)
    accs = accounts
    # 1. Accept, every business.
    accepted = {}
    failed = {}
    accs.each do |a|
      accepted[a.id] = accept(a)
    rescue StandardError => e
      Sidekiq.logger.error("MeeshoAutoLabelsJob #{a.id}: #{e.class}: #{e.message}")
      failed[a.id] = "stopped — #{e.message.truncate(200)}"
    end
    # 2. Wait until what each business just accepted is in Ready to ship.
    waiting = accs.select { |a| accepted[a.id] && accepted[a.id][:ids].any? }
    late = wait_for_ready(waiting, accepted)
    # 3. Labels, every business; one that comes back short is tried once more.
    lines = accs.map do |a|
      if failed[a.id]
        @short << a.id
        next "#{account_name(a)}: #{failed[a.id]}"
      end
      line(a) do
        made, todo, tries, split = labels_until(a, batch)
        @short.delete(a.id)
        @short << a.id if made < todo
        note = late[a.id].to_i.positive? ? " (#{late[a.id]} accepted but not in Ready to ship yet — the next run labels them)" : ""
        short = made < todo ? " ⚠ #{todo - made} label#{'s' unless todo - made == 1} not made — see Meesho Orders" : ""
        how = tries > 1 ? " (Meesho failed at first — #{tries} tries#{", the last in batches of #{split} order#{'s' unless split == 1}" if split})" : ""
        "#{accepted[a.id][:line]}, labels for #{made} of #{todo} ready to ship#{short}#{how}#{note}"
      end.tap { |l| @short << a.id if l.include?("stopped —") }
    end
    lines + not_connected.map { |n| "#{n}: not connected — nothing accepted or labelled; log in again under Business Settings → Meesho setup" }
  end

  # A retry: every business with labels still not made gets them made again (no accept — the
  # accept schedule carries on by itself). Only businesses with something to label get a line.
  def retry_run(batch, attempt)
    lines = accounts.filter_map do |a|
      todo_now = begin
        pull(a)
        self.class.label_todo(a).sum { |g| g["sub_order_ids"].size }
      rescue StandardError => e
        @short << a.id
        next "#{account_name(a)}: retry #{attempt} — couldn't read the orders (#{e.message.truncate(150)})"
      end
      next if todo_now.zero?
      line(a) do
        made, todo, _tries, split = labels_until(a, batch)
        @short << a.id if made < todo
        "retry #{attempt} of #{RETRY_MAX} — labels for #{made} of #{todo}#{' ✓' if made >= todo}" \
          "#{" (in batches of #{split})" if split && made.positive?}"
      end.tap { |l| @short << a.id if l.include?("stopped —") }
    end
    ["Labels that failed earlier, tried again:"] + (lines.empty? ? ["nothing left to label ✓"] : lines)
  end

  # Accept one business's pending orders. {line:, ids: [sub-order ids accepted]}
  def accept(account)
    pull(account)
    pending = groups(rows(account, "orders_pending"))
    accepted, ids = 0, []
    pending.each_slice(CHUNK) do |chunk|
      run = account.runs.create!(kind: "ACCEPT", trigger: MeeshoSyncRun::TRIGGER_SCHEDULE, status: "QUEUED",
                                 records: chunk.sum { |g| g["sub_order_ids"].size },
                                 message: "Accepting (daily run)…")
      MeeshoAcceptJob.new.perform(account.id, run.id, chunk)
      run.reload
      next unless run.status == "OK"
      accepted += run.records
      ids += chunk.flat_map { |g| g["sub_order_ids"] }
    end
    { line: "#{accepted} of #{pending.sum { |g| g['sub_order_ids'].size }} pending accepted", ids: ids }
  end

  # Re-read each business until its just-accepted orders show in Ready to ship (or WAIT_MAX passes).
  # Returns {account id => how many still weren't there}.
  def wait_for_ready(accs, accepted)
    left = accs.to_h { |a| [a.id, accepted[a.id][:ids]] }
    waited = 0
    loop do
      accs.each do |a|
        next if left[a.id].empty?
        pull(a)
        ready = rows(a, "orders_ready_to_ship").map { |r| r["sub_order_id"] }
        left[a.id] -= ready
      end
      break if left.values.all?(&:empty?) || waited >= WAIT_MAX
      sleep(WAIT_STEP) unless MeeshoLabelJob.no_wait?
      waited += WAIT_STEP
    end
    left.transform_values(&:size)
  rescue StandardError => e
    Sidekiq.logger.error("MeeshoAutoLabelsJob waiting for Ready to ship: #{e.class}: #{e.message}")
    {}
  end

  # One business's labels, tried until all are made, TRIES are used, or the run's time is up (@deadline,
  # a minute before the label time): two whole tries, then smaller and smaller batches of orders (SPLITS) —
  # a batch Meesho can't make doesn't hold back the rest. [made, asked, tries, last batch size or nil]
  def labels_until(account, batch)
    made, asked, tries, split = 0, nil, 0, nil
    TRIES.times do |i|
      if i.positive?
        break if @deadline && Time.current + RETRY_WAIT > @deadline
        sleep(RETRY_WAIT) unless MeeshoLabelJob.no_wait?
        pull(account)
      end
      size = i < 2 ? CHUNK : SPLITS[i - 2]
      got, todo = labels(account, batch, size)
      asked ||= todo
      made += got
      tries += 1
      split = size if i >= 2
      break if got >= todo
    end
    [made, asked || 0, tries, split]
  end

  # Make one business's labels for every Ready-to-ship order not downloaded yet, `size` orders' groups
  # to a request. [made, asked]
  def labels(account, batch, size = CHUNK)
    todo = self.class.label_todo(account)
    made = 0
    todo.each_slice(size) do |chunk|
      break if @deadline && Time.current > @deadline         # the label time has come: the retries take the rest
      run = account.runs.create!(kind: "LABELS", trigger: MeeshoSyncRun::TRIGGER_SCHEDULE, status: "QUEUED",
                                 records: chunk.sum { |g| g["sub_order_ids"].size }, result: { "batch" => batch },
                                 message: "Generating labels (automatic run)…")
      # What it made, with its own retries of the orders Meesho didn't label (their runs share the batch).
      got = MeeshoLabelJob.new.perform(account.id, run.id, chunk)
      run.reload
      made += got.is_a?(Integer) ? got : (run.status == "OK" ? run.records : 0)
    end
    [made, todo.sum { |g| g["sub_order_ids"].size }]
  end

  # Businesses with a Meesho account set up whose login has lapsed: named in the run's message, not left out silently.
  def not_connected
    MeeshoAccount.where.not(status: MeeshoAccount::STATUS_ACTIVE).where.not(supplier_id: "").where.not(supplier_identifier: "")
                 .where(sync_enabled: true).map { |a| account_name(a) }
  end

  # The account's order tabs, read now (as a manual Refresh does).
  def pull(account)
    MeeshoSyncJob.new.perform(account.id, nil, MeeshoSyncRun::TRIGGER_SCHEDULE)
  end

  def rows(account, endpoint)
    self.class.rows(account, endpoint)
  end

  def groups(rows)
    self.class.groups(rows)
  end

  def self.rows(account, endpoint)
    payload = MeeshoSyncSnapshot.find_by(account_id: account.id, endpoint: endpoint)&.payload
    Array(payload).select { |r| r.is_a?(Hash) && r["sub_order_id"].present? && r["grouping_key"].present? }
  end

  # Orders grouped as Meesho's requests take them: by grouping key.
  def self.groups(rows)
    rows.group_by { |r| r["grouping_key"] }.map do |key, rs|
      { "grouping_key" => key, "sub_order_ids" => rs.map { |r| r["sub_order_id"] }.uniq,
        "shipment_type" => rs.first["shipment_type"].presence || "forward" }
    end
  end

  # Ready-to-ship orders whose labels aren't downloaded yet, as the last pull saw them.
  def self.label_todo(account)
    groups(rows(account, "orders_ready_to_ship").select { |r| NOT_DOWNLOADED.include?(r["label"]) })
  end

  def self.lock_key
    LOCK_KEY
  end
end
