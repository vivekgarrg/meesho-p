require "test_helper"

class MeeshoAutoLabelsJobTest < ActiveSupport::TestCase
  def account
    @account ||= begin
      a = make_account(status: "ACTIVE", supplier_id: "3564327", supplier_identifier: "lffy4", supplier_name: "Cosmify")
      a.cookies = { "connect.sid" => "sess" }
      a.save!
      a
    end
  end

  def snapshot(endpoint, rows, acc = account)
    MeeshoSyncSnapshot.find_or_initialize_by(account_id: acc.id, endpoint: endpoint)
                      .update!(http_status: 200, payload: rows, fetched_at: Time.current)
  end

  # A second business, with its own Meesho account.
  def rudam
    @rudam ||= begin
      Business.create!(id: 2, name: "Rudam")
      a = make_account(business_id: 2, phone_number: "9000000002", status: "ACTIVE", supplier_id: "4313711", supplier_identifier: "rudam1",
                       supplier_name: "Rudam")
      a.cookies = { "connect.sid" => "sess2" }
      a.save!
      a
    end
  end

  def row(n, label: false, key: "g#{n}")
    { "sub_order_num" => "#{n}_1", "sub_order_id" => "#{n}_1_FORWARD", "grouping_key" => key, "shipment_type" => "forward", "label" => label }
  end

  # The real jobs talk to Meesho; here they record what they were asked to do.
  def with_fake_jobs(ready_after: Hash.new(0), short_once: [])
    calls = { pulls: 0, accept: [], labels: [], django: [], label_accounts: [] }
    moving = Hash.new { |h, k| h[k] = [] }            # account id => [[reads left, row]]
    short = short_once.dup
    pull = lambda do |id, *|
      calls[:pulls] += 1
      arrived, still = moving[id].map { |n, r| [n - 1, r] }.partition { |n, _| n <= 0 }
      moving[id] = still
      next if arrived.empty?
      snap = MeeshoSyncSnapshot.find_or_initialize_by(account_id: id, endpoint: "orders_ready_to_ship")
      snap.update!(http_status: 200, payload: Array(snap.payload) + arrived.map(&:last), fetched_at: Time.current)
    end
    swaps = {
      [MeeshoSyncJob, :perform] => pull,
      [MeeshoAcceptJob, :perform] => lambda do |id, run_id, groups|
        calls[:accept] << groups
        groups.flat_map { |g| g["sub_order_ids"] }.each do |sid|
          moving[id] << [ready_after[id] + 1, { "sub_order_id" => sid, "grouping_key" => "a-#{sid}", "shipment_type" => "forward", "label" => false }]
        end
        MeeshoSyncRun.find(run_id).finish!(true, "ok", records: groups.sum { |g| g["sub_order_ids"].size })
      end,
      [MeeshoLabelJob, :perform] => lambda do |id, run_id, groups|
        calls[:labels] << [groups, MeeshoSyncRun.find(run_id).result["batch"]]
        calls[:label_accounts] << id
        n = groups.sum { |g| g["sub_order_ids"].size }
        if (i = short.index(id)) && short.delete_at(i)  # Meesho made none of them this time (once per entry)
          MeeshoSyncRun.find(run_id).finish!(false, "Meesho couldn't make the labels", records: 0)
        else
          MeeshoSyncRun.find(run_id).finish!(true, "ok", records: n)
          snap = MeeshoSyncSnapshot.find_by(account_id: id, endpoint: "orders_ready_to_ship")
          done = groups.flat_map { |g| g["sub_order_ids"] }
          snap&.update!(payload: snap.payload.map { |r| done.include?(r["sub_order_id"]) ? r.merge("label" => "Downloaded") : r })
        end
      end,
    }
    originals = swaps.keys.to_h { |(k, m)| [[k, m], k.instance_method(m)] }
    swaps.each { |(k, m), fn| k.define_method(m) { |*a| fn.call(*a) } }
    original_run = DjangoCommand.method(:run)
    DjangoCommand.define_singleton_method(:run) { |*a, **| calls[:django] << a; { "sent" => { "telegram" => "sent" } } }
    yield calls
  ensure
    originals&.each { |(k, m), im| k.define_method(m, im) }
    DjangoCommand.define_singleton_method(:run, original_run) if original_run
  end

  test "it does nothing while the automation is switched off" do
    with_fake_jobs do |calls|
      account
      MeeshoAutoSetting.create!(enabled: false, label_times: ["17:00"])
      MeeshoAutoLabelsJob.new.perform
      assert_equal 0, calls[:pulls]
      assert_empty calls[:django]
    end
  end

  test "every 30 minutes: every pending order is accepted, and no labels are made" do
    snapshot("orders_pending", [row(1, key: "shared"), row(2, key: "shared"), row(3), { "sub_order_num" => "4_1" }])
    snapshot("orders_ready_to_ship", [row(5)])
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("accept")
      # One accept request, grouped by grouping key; a row without ids is left alone.
      assert_equal [[{ "grouping_key" => "shared", "sub_order_ids" => %w[1_1_FORWARD 2_1_FORWARD], "shipment_type" => "forward" },
                     { "grouping_key" => "g3", "sub_order_ids" => %w[3_1_FORWARD], "shipment_type" => "forward" }]], calls[:accept]
      assert_empty calls[:labels]
      assert_equal 1, calls[:pulls]
      assert_equal ["Cosmify: 3 of 3 pending accepted"], summary
      assert_empty calls[:django]                                                # no labels, nothing to keep
    end
  end

  test "5 PM: pending accepted, then labels for every ready-to-ship order not downloaded, in one batch" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [row(1)])
    snapshot("orders_ready_to_ship", [row(5), row(6, label: "Not Downloaded"), row(7, label: "Downloaded")])
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels")
      assert_equal 1, calls[:accept].size
      assert_equal 2, calls[:pulls]                                              # before accepting, and after
      (groups, batch), = calls[:labels]
      # 7's label was downloaded already; 1, just accepted, is labelled with the rest.
      assert_equal %w[1_1_FORWARD 5_1_FORWARD 6_1_FORWARD], groups.flat_map { |g| g["sub_order_ids"] }.sort
      assert_match(/\Aauto-\d{8}-\d{4}-/, batch)                                 # one batch: one "Download merged labels"
      assert_equal ["Cosmify: 1 of 1 pending accepted, labels for 3 of 3 ready to ship"], summary
      # The labels are merged, sorted and kept for "Latest labels" — not sent anywhere.
      assert_equal [["meesho_save_labels", "--batch", batch, "--summary", summary.join("\n")]], calls[:django]
      assert_equal %w[ACCEPT LABELS], account.runs.order(:id).pluck(:kind)
    end
  end

  test "two businesses: both accepted, both waited for, both labelled — then one PDF" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [row(1)])
    snapshot("orders_ready_to_ship", [])
    snapshot("orders_pending", [row(21), row(22)], rudam)
    snapshot("orders_ready_to_ship", [], rudam)
    # Meesho moves Rudam's accepted orders to Ready to ship only after three more reads.
    with_fake_jobs(ready_after: { rudam.id => 3 }.tap { |h| h.default = 0 }) do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels")
      assert_equal [account.id, rudam.id].sort, calls[:label_accounts].uniq.sort
      assert_includes summary, "Cosmify: 1 of 1 pending accepted, labels for 1 of 1 ready to ship"
      assert_includes summary, "Rudam: 2 of 2 pending accepted, labels for 2 of 2 ready to ship"
      batches = calls[:labels].map(&:last).uniq
      assert_equal 1, batches.size                                               # one batch, one PDF
      assert_equal 1, calls[:django].size                                        # kept / sent once, after both
    end
  end

  test "a business whose labels come back short is tried again before the PDF is made" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(5)])
    with_fake_jobs(short_once: [account.id]) do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels")
      assert_equal 2, calls[:labels].size                                        # tried, then again
      assert_equal ["Cosmify: 0 of 0 pending accepted, labels for 1 of 1 ready to ship (Meesho failed at first — 2 tries)"], summary
    end
  end

  test "labels still not made by the time are said, and nothing is tried again after it" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(5), row(6)])
    fails = MeeshoAutoLabelsJob::TRIES + 1
    with_fake_jobs(short_once: [account.id] * fails) do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels")                    # every try of the run: none made
      assert_match(/labels for 0 of 2 ready to ship ⚠ 2 labels not made/, summary.first)
      assert_match(/Labels not made by the time for 1 business — the next label time's run makes them/, summary.last)
      assert_empty MeeshoAutoLabelsJob.jobs                                     # no retries after the time
      refute_includes calls[:django].last, "--quiet-empty"                     # the run always says how it went
    end
  end

  test "a retry by hand that still can't make any stays quiet, and queues nothing more" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(5), row(6)])
    with_fake_jobs(short_once: [account.id] * (MeeshoAutoLabelsJob::TRIES + 1)) do |calls|    # the batches of 1 are 2 requests
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels_retry", false, 1)
      assert_equal "Cosmify: retry 1 of 12 — labels for 0 of 2", summary[1]
      assert_empty MeeshoAutoLabelsJob.jobs
      assert_includes calls[:django].last, "--quiet-empty"                     # nothing made: nothing sent

      summary = MeeshoAutoLabelsJob.new.perform("labels_retry", false, 2)      # made this time
      assert_equal "Cosmify: retry 2 of 12 — labels for 2 of 2 ✓", summary[1]
      assert_equal calls[:labels].last.last, calls[:django].last[calls[:django].last.index("--batch") + 1]   # its own PDF
    end
  end



  test "orders Meesho never moves to Ready to ship, and a business not logged in, are said — not left out silently" do
    Business.create!(id: account.business_id, name: "Cosmify")
    Business.create!(id: 3, name: "Rudam")
    make_account(business_id: 3, phone_number: "9000000003", status: "FAILED", supplier_id: "77", supplier_identifier: "x", sync_enabled: true)
    snapshot("orders_pending", [row(1)])
    snapshot("orders_ready_to_ship", [])
    with_fake_jobs(ready_after: Hash.new(1000)) do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels")
      assert_match(/Cosmify: 1 of 1 pending accepted, labels for 0 of 0 ready to ship \(1 accepted but not in Ready to ship yet/, summary.first)
      assert_match(/Rudam: not connected/, summary.last)
      assert_includes calls[:django].first.last, "Rudam: not connected"           # in the Telegram message too
    end
  end

  test "an account that fails doesn't stop the others" do
    account
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      MeeshoSyncJob.define_method(:perform) { |*| raise MeeshoClient::AuthError, "session expired" }
      assert_match(/stopped — session expired/, MeeshoAutoLabelsJob.new.perform("labels").first)
    end
  end

  test "the scheduler follows the setting: labels at each label time, accepts every N minutes between" do
    ist = ActiveSupport::TimeZone["Asia/Kolkata"]
    setting = MeeshoAutoSetting.create!(enabled: true, accept_every_minutes: 30, label_times: ["11:00", "17:00"])
    tick = ->(at) { travel_to(ist.parse(at)) { MeeshoScheduleJob.new.send(:queue_automation, Time.current) } }
    steps = -> { MeeshoAutoLabelsJob.jobs.map { |j| j["args"].first } }

    tick.("2026-11-02 10:00")                 # first tick: accept
    tick.("2026-11-02 10:15")                 # 15 min later: not yet
    tick.("2026-11-02 10:30")                 # 30 min: accept
    tick.("2026-11-02 10:45")                 # 15 min before a label time: labels (which accept too) — no separate accept
    tick.("2026-11-02 11:00")                 # that slot is under way: nothing new
    tick.("2026-11-02 11:15")                 # accepting carries on, counted from the labels run
    assert_equal %w[accept accept send labels accept], steps.()
    send, labels = MeeshoAutoLabelsJob.jobs[2], MeeshoAutoLabelsJob.jobs[3]
    assert_equal ist.parse("2026-11-02 11:00").to_f, send["at"]                # the send booked for 11:00, on its own
    assert_equal send["args"].last, labels["args"].last                        # the same batch
    assert_equal [ist.parse("2026-11-02 11:00").iso8601, true], labels["args"].last.values_at("send_at", "booked")

    MeeshoAutoLabelsJob.jobs.clear
    setting.update!(accept_every_minutes: 0, last_labels_at: nil)
    tick.("2026-11-02 18:30")                 # 5 PM was missed by over an hour (worker down): skipped, not run late
    tick.("2026-11-02 17:40")                 # within the hour: run late (and sent as soon as it's made)
    assert_equal %w[labels], steps.()
    refute MeeshoAutoLabelsJob.jobs.last["args"].last["booked"]

    MeeshoAutoLabelsJob.jobs.clear
    setting.update!(label_times: ["00:05"], last_labels_at: nil)
    tick.("2026-11-02 23:50")                 # 00:05 starts at 23:50 the evening before
    assert_equal [ist.parse("2026-11-03 00:05").iso8601] * 2, MeeshoAutoLabelsJob.jobs.map { |j| j["args"].last["send_at"] }

    MeeshoAutoLabelsJob.jobs.clear
    setting.update!(enabled: false)
    tick.("2026-11-03 17:00")
    assert_empty steps.()
  end

  test "accept & print together: nothing is accepted between label times; each label time accepts and makes labels in one run" do
    ist = ActiveSupport::TimeZone["Asia/Kolkata"]
    MeeshoAutoSetting.create!(enabled: true, accept_every_minutes: 0, label_times: ["11:00", "17:00"])
    tick = ->(at) { travel_to(ist.parse(at)) { MeeshoScheduleJob.new.send(:queue_automation, Time.current) } }
    steps = -> { MeeshoAutoLabelsJob.jobs.map { |j| j["args"].first } }

    %w[09:00 09:30 10:30 10:44].each { |t| tick.("2026-11-02 #{t}") }        # all morning: nothing
    assert_empty steps.()
    tick.("2026-11-02 10:45")                                                 # for 11:00: one run — accept, then labels
    %w[11:00 13:00 16:44].each { |t| tick.("2026-11-02 #{t}") }
    tick.("2026-11-02 16:45")
    assert_equal %w[send labels send labels], steps.()
  end

  test "Meesho failing again and again: two whole tries, then smaller and smaller batches of orders" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", (1..12).map { |n| row(n) })
    with_fake_jobs(short_once: [account.id] * 3) do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels")
      # 12 orders whole, whole again, in one batch of 50 — all failed — then in batches of 10: made.
      assert_equal [12, 12, 12, 10, 2], calls[:labels].map { |g, _| g.sum { |x| x["sub_order_ids"].size } }
      assert_equal 1, calls[:labels].map(&:last).uniq.size                     # still one batch, one PDF
      assert_equal ["Cosmify: 0 of 0 pending accepted, labels for 12 of 12 ready to ship " \
                    "(Meesho failed at first — 4 tries, the last in batches of 10 orders)"], summary
      assert_empty MeeshoAutoLabelsJob.jobs                                    # nothing left for later retries
    end
  end

  test "a label time: made from 15 minutes before, orders since picked up 5 minutes before, sent merged at the time" do
    ist = ActiveSupport::TimeZone["Asia/Kolkata"]
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [row(1)])
    snapshot("orders_ready_to_ship", [row(5)])
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["08:00"])
      send_at = ist.parse("2026-11-02 08:00")
      batch = MeeshoAutoLabelsJob.batch_name(send_at)
      opts = { "send_at" => send_at.iso8601, "batch" => batch, "booked" => true }
      travel_to(ist.parse("2026-11-02 07:45")) { MeeshoAutoLabelsJob.new.perform("labels", false, 0, opts) }
      assert_empty calls[:django]                                              # made, not sent yet
      top = MeeshoAutoLabelsJob.jobs.last
      assert_equal "labels", top["args"].first
      assert_in_delta (send_at - 5.minutes).to_f, top["at"], 1
      assert_equal [batch], calls[:labels].map(&:last).uniq

      # 7:55 — an order came in since: accepted and labelled into the same batch. The send is already booked.
      snapshot("orders_pending", [row(30)])
      MeeshoAutoLabelsJob.jobs.clear
      travel_to(ist.parse("2026-11-02 07:55")) { MeeshoAutoLabelsJob.new.perform(*top["args"]) }
      assert_empty calls[:django]
      assert_empty MeeshoAutoLabelsJob.jobs
      assert_equal [batch], calls[:labels].map(&:last).uniq

      # 8:00 — the booked send: one merged PDF, saying both rounds.
      travel_to(send_at) { MeeshoAutoLabelsJob.new.perform("send", false, 0, opts) }
      assert_equal 1, calls[:django].size
      args = calls[:django].first
      assert_equal batch, args[args.index("--batch") + 1]
      text = args[args.index("--summary") + 1]
      assert_match(/labels for 2 of 2 ready to ship/, text)
      assert_match(/Orders since, 5 minutes before sending:\nCosmify: 1 of 1 pending accepted, labels for 1 of 1/, text)
      assert_empty MeeshoAutoLabelsJob.jobs
    end
  end

  test "the send goes at the time even when the labels run hasn't finished; what it makes after is sent the moment it's done" do
    ist = ActiveSupport::TimeZone["Asia/Kolkata"]
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(5)])
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["08:00"])
      send_at = ist.parse("2026-11-02 08:00")
      opts = { "send_at" => send_at.iso8601, "batch" => MeeshoAutoLabelsJob.batch_name(send_at), "booked" => true }
      travel_to(send_at) { MeeshoAutoLabelsJob.new.perform("send", false, 0, opts) }      # no round has finished
      assert_equal 1, calls[:django].size
      assert_match(/hadn't finished by the time/, calls[:django].first[calls[:django].first.index("--summary") + 1])

      travel_to(send_at + 3.minutes) { MeeshoAutoLabelsJob.new.perform("labels", false, 0, opts.merge("round" => 2)) }
      late = calls[:django].last
      assert_match(/\A#{opts["batch"]}-late-/, late[late.index("--batch") + 1])
      assert_includes late, "--quiet-empty"                                    # sent only if it made any
      assert_empty MeeshoAutoLabelsJob.jobs
    end
  end

  test "a lock left by a run that isn't going any more is taken over; a live run's is not" do
    store = { MeeshoAutoLabelsJob::LOCK_KEY => "gone-jid" }
    redis = Object.new
    redis.define_singleton_method(:call) do |cmd, key, *rest|
      case cmd
      when "GET" then store[key]
      when "SET"
        next nil if rest.include?("NX") && store.key?(key)
        store[key] = rest.first
        "OK"
      end
    end
    original = Sidekiq.method(:redis)
    Sidekiq.define_singleton_method(:redis) { |&blk| blk.call(redis) }
    alive = []
    real_each = Sidekiq::WorkSet.instance_method(:each)
    Sidekiq::WorkSet.define_method(:each) { |&blk| alive.each { |j| blk.call("p", "t", Struct.new(:job).new(Struct.new(:jid).new(j))) } }
    job = MeeshoAutoLabelsJob.new
    job.jid = "new-jid"
    assert job.send(:real_lock)                                              # the dead run's lock: taken over
    assert_equal "new-jid", store[MeeshoAutoLabelsJob::LOCK_KEY]

    alive << "new-jid"
    other = MeeshoAutoLabelsJob.new
    other.jid = "other-jid"
    refute other.send(:real_lock)                                            # a live run's: waited for
  ensure
    Sidekiq.define_singleton_method(:redis, original) if original
    Sidekiq::WorkSet.define_method(:each, real_each) if real_each
  end

  test "labels not made by the label time are sent as they are, and not tried again after" do
    ist = ActiveSupport::TimeZone["Asia/Kolkata"]
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(5)])
    with_fake_jobs(short_once: [account.id] * 20) do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["08:00"])
      send_at = ist.parse("2026-11-02 08:00")
      opts = { "send_at" => send_at.iso8601, "batch" => MeeshoAutoLabelsJob.batch_name(send_at), "booked" => true }
      travel_to(ist.parse("2026-11-02 07:58")) { MeeshoAutoLabelsJob.new.perform("labels", false, 0, opts) }   # late: no top-up
      assert_empty MeeshoAutoLabelsJob.jobs
      travel_to(send_at) { MeeshoAutoLabelsJob.new.perform("send", false, 0, opts) }
      assert_equal 1, calls[:django].size                                       # sent on time
      assert_match(/Labels not made by the time/, calls[:django].first[calls[:django].first.index("--summary") + 1])
      assert_empty MeeshoAutoLabelsJob.jobs                                     # and not tried again after
    end
  end

  test "only the minute scheduler is in the cron schedule — times come from the setting" do
    schedule = YAML.load_file(Rails.root.join("config/schedule.yml"))
    # Labels and accepting run from the minute scheduler only (besides it: daily housekeeping, the
    # Return Guard, the Flipkart session keep-alive and Flipkart's own automation — none of them Meesho's).
    assert_equal({ "meesho_schedule" => "MeeshoScheduleJob", "housekeeping" => "HousekeepingJob",
                   "return_guard" => "ReturnGuardJob", "flipkart_refresh" => "FlipkartRefreshJob",
                   "flipkart_auto" => "FlipkartAutoJob" },
                 schedule.transform_values { |v| v["class"] })
  end

  test "labels made but not kept yet (a PDF that wouldn't download) queue nothing after the time — the next send takes them in" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(8)])
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      DjangoCommand.define_singleton_method(:run) { |*a, **| calls[:django] << a; { "labels" => 0, "waiting" => 1 } }
      MeeshoAutoLabelsJob.new.perform("labels")
      assert_empty MeeshoAutoLabelsJob.jobs
    end
  end

  test "a keep that fails is tried again at once" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_pending", [])
    snapshot("orders_ready_to_ship", [row(9)])
    with_fake_jobs do |_calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      tries = 0
      DjangoCommand.define_singleton_method(:run) { |*| tries += 1; raise DjangoCommand::Failed, "parser crashed" if tries == 1; { "labels" => 1 } }
      MeeshoAutoLabelsJob.new.perform("labels")
      assert_equal 2, tries
      assert_empty MeeshoAutoLabelsJob.jobs
    end
  end

  test "a request Meesho finished after the wait is looked up before the labels are kept" do
    Business.create!(id: account.business_id, name: "Cosmify")
    snapshot("orders_ready_to_ship", [])
    account.runs.create!(kind: "LABELS", trigger: "SCHEDULE", status: "FAILED", records: 3, result: { "batch" => "auto-x", "request_id" => "late9" })
    found = []
    original = MeeshoLabelJob.instance_method(:recover)
    MeeshoLabelJob.define_method(:recover) { |a| found << a.id; 1 }
    with_fake_jobs do |calls|
      MeeshoAutoSetting.create!(enabled: true, label_times: ["17:00"])
      summary = MeeshoAutoLabelsJob.new.perform("labels_retry", false, 3)
      assert_equal [account.id], found
      assert_match(/1 label request Meesho finished after the wait/, summary.last)
      refute_includes calls[:django].last, "--quiet-empty"                     # it brings labels: said and sent
    end
  ensure
    MeeshoLabelJob.define_method(:recover, original)
  end

end
