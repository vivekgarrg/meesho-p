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
# A labels run — at the label time itself, once — goes business by business
# through each step before the next, so the one PDF has every business's labels:
#   1. accept every business's pending orders;
#   2. wait (re-reading, up to WAIT_MAX) until each business's just-accepted
#      orders are in Ready to ship — Meesho takes a moment to move them, and
#      labelling straight away found nothing ("accept & print together");
#   3. ask Meesho for every business's labels — once each, business after
#      business, every business always asked (no deadline cuts one off);
#   4. merge, sort and send — saying which business, if any, is missing and why
#      (a business whose Meesho login has lapsed is named too).
#
# Labels are asked for ONCE per label time: nothing is asked again — not a
# request Meesho failed, not one it made only some of, not in smaller batches.
# Asking again and again is what made Meesho refuse (one business's retries
# also ran out the time of the next). Labels not made are said in the message;
# the next label time's run makes them (it labels every Ready-to-ship order not
# downloaded yet), or Generate on Meesho Orders makes them now. A request
# Meesho finished after the wait is only looked up in its label history (never
# asked again) and its labels come with the next PDF.
#
# The automation starts switched off: a development copy of the worker, logged
# in to the same Meesho accounts but with its own database, does nothing until
# someone switches it on there.
class MeeshoAutoLabelsJob
  include Sidekiq::Job
  sidekiq_options queue: "critical", retry: false      # never accept or send twice by itself

  CHUNK = 500                                          # orders per accept / label request
  NOT_DOWNLOADED = [false, "Not Downloaded"].freeze

  STEPS = %w[accept labels labels_retry send].freeze  # "send" / "labels_retry": only from before (see perform)
  WAIT_STEP = 20                                       # seconds between looks for the just-accepted orders,
  WAIT_MAX = 180                                       # and how long to keep looking
  LOCK_KEY = "meesho_auto:lock".freeze
  LOCK_TTL = 45 * 60

  def self.batch_name(at = Time.current)
    "auto-#{at.in_time_zone('Asia/Kolkata').strftime('%Y%m%d-%H%M')}-#{SecureRandom.hex(3)}"
  end

  def self.enabled?
    MeeshoAutoSetting.current&.enabled || false
  end

  # step: "accept" (accept only) or "labels" (accept, then make the labels — a label time's run).
  # force: run even with the automation off (by hand, from a console). Returns one line per account.
  # "send", "labels_retry" and a labels run's "round" 2 come only from jobs queued before labels were
  # asked once at the time — they do nothing now (the run sends its own labels).
  def perform(step = "labels", force = false, _attempt = 0, opts = {})
    raise ArgumentError, "unknown step #{step.inspect}" unless STEPS.include?(step)
    return unless force || self.class.enabled?
    opts = (opts || {}).stringify_keys
    if step == "send" || step == "labels_retry" || opts["round"].to_i == 2
      Sidekiq.logger.info("MeeshoAutoLabelsJob: #{step} from an earlier schedule skipped — labels are asked once, at the time")
      return
    end
    unless lock
      # One run at a time: labels wait for the accept to finish; an accept just skips.
      self.class.perform_in(60, step, force) if step == "labels"
      return
    end
    begin
      batch = self.class.batch_name
      summary = if step == "labels"
                  finish(batch, labels_run(batch))
                else
                  accounts.map { |a| line(a) { accept(a)[:line] } }
                end
      Sidekiq.logger.info("MeeshoAutoLabelsJob #{step} #{batch}: #{summary.join(' | ')}")
      summary
    ensure
      unlock
    end
  end

  private

  # Labels of requests Meesho finished after an earlier wait brought in (looked up, never asked again),
  # then merged, kept and sent. A keep that fails is tried once more at once — the labels made must go out.
  def finish(batch, summary)
    recovered = recover_late
    summary += ["#{recovered} label request#{'s' unless recovered == 1} Meesho finished after the wait — included."] if recovered.positive?
    short = @short.uniq.size
    if short.positive?
      summary += ["⚠ Labels not made for #{short} business#{'es' unless short == 1} — the next label time's run makes them, " \
                  "or Generate them now on Meesho Orders."]
    end
    if keep(batch, summary).nil?
      sleep(15) unless MeeshoLabelJob.no_wait?
      keep(batch, summary)
    end
    summary
  end

  # Merge, sort and keep the run's labels for "Latest labels" (Django) — with earlier labels that never
  # reached Labels (label_keep). What it printed, or nil when it failed.
  def keep(batch, summary)
    DjangoCommand.run("meesho_save_labels", "--batch", batch, "--summary", summary.join("\n"))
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

  def running?(holder)
    Sidekiq::WorkSet.new.any? { |_process, _thread, work| work.job.jid == holder }
  rescue StandardError
    true                                                 # can't tell: left to its TTL, as before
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
  def labels_run(batch)
    @short = []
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
    # 3. Labels, every business, asked once each.
    lines = accs.map do |a|
      if failed[a.id]
        @short << a.id
        next "#{account_name(a)}: #{failed[a.id]}"
      end
      line(a) do
        made, todo = labels(a, batch)
        @short << a.id if made < todo
        note = late[a.id].to_i.positive? ? " (#{late[a.id]} accepted but not in Ready to ship yet — the next run labels them)" : ""
        short = made < todo ? " ⚠ #{todo - made} label#{'s' unless todo - made == 1} not made — the next label time makes them" : ""
        "#{accepted[a.id][:line]}, labels for #{made} of #{todo} ready to ship#{short}#{note}"
      end.tap { |l| @short << a.id if l.include?("stopped —") }
    end
    lines + not_connected.map { |n| "#{n}: not connected — nothing accepted or labelled; log in again under Business Settings → Meesho setup" }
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

  # Make one business's labels for every Ready-to-ship order not downloaded yet — one request per CHUNK
  # orders, each asked once. [made, asked]
  def labels(account, batch)
    todo = self.class.label_todo(account)
    made = 0
    todo.each_slice(CHUNK) do |chunk|
      run = account.runs.create!(kind: "LABELS", trigger: MeeshoSyncRun::TRIGGER_SCHEDULE, status: "QUEUED",
                                 records: chunk.sum { |g| g["sub_order_ids"].size }, result: { "batch" => batch },
                                 message: "Generating labels (automatic run)…")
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
