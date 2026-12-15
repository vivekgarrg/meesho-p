require "test_helper"

class MeeshoLabelJobTest < ActiveSupport::TestCase
  LABEL_URL = "https://supplier.meesho.com/api/fulfillment/orders/reqDownloadLabelV2"
  HISTORY_URL = "https://supplier.meesho.com/api/fulfillment/orders/fetchLabelDownloadHistory"
  DOWNLOADED_URL = "https://supplier.meesho.com/api/fulfillment/orders/updateGroupDownloadBackendFlag"
  PDF = "https://storage.googleapis.com/gcs-supl-fnf-pdf-prd/labels/merged/generic/x/Sub_Order_Labels_1.pdf?X-Goog-Signature=abc"
  GROUPS = [
    { "grouping_key" => "347709574790057152_1_FORWARD_1_1", "sub_order_ids" => ["347709574790057152_1_FORWARD"], "shipment_type" => "forward" },
    { "grouping_key" => "347607850925271424_1_FORWARD_1_1", "sub_order_ids" => ["347607850925271424_1_FORWARD"], "shipment_type" => "forward" },
  ].freeze

  def account
    @account ||= begin
      a = make_account(status: "ACTIVE", supplier_id: "4313711", supplier_identifier: "xzvey", supplier_name: "Rudam")
      a.cookies = { "connect.sid" => "sess" }
      a.save!
      a
    end
  end

  # A fresh read of Ready to ship (before asking again for what Meesho didn't label) is the
  # snapshot @ready_rows, recorded in @pulls — no rows unless a test sets them.
  setup do
    @flag_stub = stub_request(:post, DOWNLOADED_URL).to_return(status: 200, body: "{}")
    @pulls = []
    @ready_rows = []
    test = self
    @original_pull = MeeshoSyncJob.instance_method(:perform)
    MeeshoSyncJob.define_method(:perform) do |id, *|
      test.instance_variable_get(:@pulls) << id
      MeeshoSyncSnapshot.find_or_initialize_by(account_id: id, endpoint: "orders_ready_to_ship")
                        .update!(http_status: 200, payload: test.instance_variable_get(:@ready_rows), fetched_at: Time.current)
    end
  end

  teardown do
    MeeshoSyncJob.define_method(:perform, @original_pull)
  end

  def label_run
    @label_run ||= account.runs.create!(kind: "LABELS", trigger: "MANUAL", records: 2, result: { "batch" => "b1" })
  end

  def history(*entries, polling: false)
    { status: 200, headers: { "Content-Type" => "application/json" },
      body: { is_polling: polling, polling_time_ms: 10000, data: entries }.to_json }
  end

  def entry(id, progress, url: nil, status: nil, success: 2, total: 2)
    { request_id: id, label_url: url, progress_percent: progress, requested_at_msg: "Requested on 31 Oct 2026, 09:33 AM",
      status: status || (progress >= 100 ? "PROCESSED" : "PROCESSING"), status_message: "Processing Completed",
      success_suborder_count: success, total_suborder_count: total }
  end

  test "labels are requested exactly as the panel does, and the PDF link is kept" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history(entry("old", 100, url: "https://old")),
                                               history(entry("new", 40), entry("old", 100, url: "https://old"), polling: true),
                                               history(entry("new", 100, url: PDF), entry("old", 100, url: "https://old")))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)

    assert_requested(:post, LABEL_URL, times: 1) do |req|
      b = JSON.parse(req.body)
      b.values_at("current_status", "requested_status", "max_transitions", "include_all", "enable_hold") == [1, 101, 2000, false, true] &&
        b["groups"] == GROUPS && b["supplier_details"]["id"] == 4313711 && req.headers["Referer"].end_with?("/orders/ready-to-ship")
    end
    label_run.reload
    assert_equal "OK", label_run.status
    assert_equal({ "batch" => "b1", "label_url" => PDF, "success" => 2, "total" => 2, "request_id" => "new", "flagged" => true }, label_run.result)
    assert_equal "Labels ready — 2 of 2 orders.", label_run.message
    # Marked downloaded, exactly as the panel does — and only ours.
    assert_requested(:post, DOWNLOADED_URL, times: 1) do |req|
      JSON.parse(req.body) == { "supplier_id" => 4313711, "identifier" => "xzvey", "request_id" => "new",
                                "child_supplier_identifier" => nil, "child_supplier_id" => nil } &&
        req.headers["Referer"].end_with?("/orders/ready-to-ship")
    end
    assert_equal 1, MeeshoSyncJob.jobs.size
  end

  test "some orders without a label are reported" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: { request_id: "r9" }.to_json, headers: { "Content-Type" => "application/json" })
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("r9", 100, url: PDF, success: 1, total: 2)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "OK", label_run.reload.status
    assert_match(/1 of 2 orders\. 1 could not be labelled/, label_run.message)
  end

  test "a failed request is reported" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("x", 100, status: "FAILED")))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "FAILED", label_run.reload.status
    assert_nil label_run.result["label_url"]                 # the batch id stays, no link
  end

  test "never finishing says where to get them" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("slow", 60)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "FAILED", label_run.reload.status
    assert_match(/hasn't finished the labels \(60% when last checked\)/, label_run.message)
  end

  test "labels stay available when marking them downloaded fails" do
    remove_request_stub(@flag_stub)
    stub_request(:post, DOWNLOADED_URL).to_return(status: 500, body: "{}")
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("n2", 100, url: PDF)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    label_run.reload
    assert_equal ["OK", PDF, false], [label_run.status, label_run.result["label_url"], label_run.result["flagged"]]
    assert_match(/Meesho wasn't told they were downloaded/, label_run.message)
  end

  test "a failed or unfinished request is never marked downloaded" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("x", 100, status: "FAILED")))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_not_requested(:post, DOWNLOADED_URL)
  end

  test "a Generate is merged, sorted and kept once its last business's labels are made" do
    calls = []
    original = DjangoCommand.method(:run)
    DjangoCommand.define_singleton_method(:run) { |*a, **| calls << a; {} }
    other = make_account(status: "ACTIVE", business_id: 2, supplier_id: "1", supplier_identifier: "x")
    mine = account.runs.create!(kind: "LABELS", trigger: "MANUAL", status: "OK", result: { "batch" => "b9", "label_url" => "u" })
    theirs = other.runs.create!(kind: "LABELS", trigger: "MANUAL", status: "RUNNING", result: { "batch" => "b9" })
    MeeshoLabelJob.new.send(:keep, mine)
    assert_empty calls                                                              # the other business isn't done yet
    theirs.update!(status: "OK", result: { "batch" => "b9", "label_url" => "v" })
    MeeshoLabelJob.new.send(:keep, theirs)
    assert_equal [["meesho_save_labels", "--batch", "b9", "--trigger", "MANUAL"]], calls
    auto = account.runs.create!(kind: "LABELS", trigger: "SCHEDULE", status: "OK", result: { "batch" => "auto-1", "label_url" => "u" })
    MeeshoLabelJob.new.send(:keep, auto)
    assert_equal 1, calls.size                                                      # automatic runs keep theirs themselves
  ensure
    DjangoCommand.define_singleton_method(:run, original)
  end

  test "Meesho busy with another request (HTTP 423) is waited out, not a failure" do
    busy = { status: 423, headers: { "Content-Type" => "application/json" },
             body: { error: "SUPPLIER_REQUEST_LOCK_BUSY | A request is already in progress. Please wait for some time." }.to_json }
    stub_request(:post, LABEL_URL).to_return(busy, busy, { status: 200, body: "{}" })
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("new", 100, url: PDF)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "OK", label_run.reload.status, label_run.message
    assert_requested(:post, LABEL_URL, times: 3)
  end

  test "a temporary problem at Meesho (5xx, timeout) is asked again, not a failure" do
    down = { status: 502, headers: { "Content-Type" => "application/json" }, body: { message: "Bad gateway" }.to_json }
    stub_request(:post, LABEL_URL).to_return(down, { status: 503, body: "" }).then.to_timeout.then.to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("new", 100, url: PDF)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "OK", label_run.reload.status, label_run.message
    assert_requested(:post, LABEL_URL, times: 4)
  end

  test "a refusal that isn't temporary fails at once" do
    stub_request(:post, LABEL_URL).to_return(status: 400, headers: { "Content-Type" => "application/json" },
                                             body: { message: "Invalid sub order ids" }.to_json)
    stub_request(:post, HISTORY_URL).to_return(history)
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "FAILED", label_run.reload.status
    assert_requested(:post, LABEL_URL, times: 1)
  end

  # Ready to ship as a fresh read would find it: of `groups`, these sub-orders still without a label.
  def ready_without_label(groups, *sub_ids)
    @ready_rows = groups.flat_map do |g|
      g["sub_order_ids"].map { |id| { "sub_order_id" => id, "grouping_key" => g["grouping_key"], "label" => sub_ids.include?(id) ? false : "Downloaded" } }
    end
  end

  def label_bodies
    bodies = []
    WebMock::RequestRegistry.instance.requested_signatures.hash.each do |sig, n|
      n.times { bodies << JSON.parse(sig.body) } if sig.uri.to_s.include?("reqDownloadLabelV2")
    end
    bodies
  end

  test "a request Meesho failed is asked again for the orders still without a label — same batch, same PDF" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("x", 100, status: "FAILED")),                  # first: failed
                                               history(entry("x", 100, status: "FAILED")),
                                               history(entry("y", 100, url: PDF, success: 1, total: 1), entry("x", 100, status: "FAILED")))
    ready_without_label(GROUPS, GROUPS[1]["sub_order_ids"].first)
    assert_equal 1, MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal [account.id], @pulls
    # Asked again only for the order Meesho hadn't labelled.
    assert_equal [GROUPS, [GROUPS[1]]], label_bodies.map { |b| b["groups"] }
    retry_run = account.runs.where(kind: "LABELS").where.not(id: label_run.id).sole
    assert_equal({ "batch" => "b1", "retry_of" => label_run.id }, retry_run.result.slice("batch", "retry_of"))
    assert_equal ["OK", PDF], [retry_run.status, retry_run.result["label_url"]]
    assert_equal "FAILED", label_run.reload.status
  end

  test "labels made for only some orders: the others are asked again; failing again, in halves" do
    four = (1..4).map { |n| { "grouping_key" => "k#{n}", "sub_order_ids" => ["#{n}_1_FORWARD"], "shipment_type" => "forward" } }
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(
      history, history(entry("a", 100, url: PDF, success: 1, total: 4)),                                 # 1 of 4
      history(entry("a", 100, url: PDF)), history(entry("b", 100, status: "FAILED"), entry("a", 100, url: PDF)),   # the 3 again: failed
      history(entry("b", 100, status: "FAILED")), history(entry("c", 100, url: PDF, success: 2, total: 2), entry("b", 100, status: "FAILED")),
      history(entry("c", 100, url: PDF)), history(entry("d", 100, url: PDF, success: 1, total: 1), entry("c", 100, url: PDF)))
    ready_without_label(four, *%w[2_1_FORWARD 3_1_FORWARD 4_1_FORWARD])
    made = MeeshoLabelJob.new.perform(account.id, label_run.id, four)
    assert_equal 1 + 2 + 1, made
    sizes = label_bodies.map { |b| b["groups"].map { |g| g["grouping_key"] } }
    assert_equal [%w[k1 k2 k3 k4], %w[k2 k3 k4], %w[k2 k3], %w[k4]], sizes
    assert_equal 4, account.runs.where(kind: "LABELS").count
  end

  test "a request Meesho hasn't finished isn't asked again — its labels are picked up when it does" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("x", 40)))
    ready_without_label(GROUPS, *GROUPS.flat_map { |g| g["sub_order_ids"] })
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_empty @pulls
    assert_requested(:post, LABEL_URL, times: 1)
  end

  test "labels are asked for with the panel's own version for them" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: "{}")
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("new", 100, url: PDF)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_requested(:post, LABEL_URL) { |req| req.headers["Client-Package-Version"] == "1.0.11" }
  end

  test "still busy after every wait, it fails saying so" do
    stub_request(:post, LABEL_URL).to_return(status: 423, headers: { "Content-Type" => "application/json" },
                                             body: { error: "SUPPLIER_REQUEST_LOCK_BUSY | busy" }.to_json)
    stub_request(:post, HISTORY_URL).to_return(history)
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    assert_equal "FAILED", label_run.reload.status
    assert_match(/HTTP 423/, label_run.message)
    assert_requested(:post, LABEL_URL, times: 1 + MeeshoLabelJob::LOCK_WAITS.size)
  end

  test "a request Meesho finishes after the wait is kept, and its labels picked up by the next run" do
    stub_request(:post, LABEL_URL).to_return(status: 200, body: { request_id: "late1" }.to_json, headers: { "Content-Type" => "application/json" })
    stub_request(:post, HISTORY_URL).to_return(history, history(entry("late1", 60)))
    MeeshoLabelJob.new.perform(account.id, label_run.id, GROUPS)
    label_run.reload
    assert_equal ["FAILED", "late1"], [label_run.status, label_run.result["request_id"]]
    assert_equal [label_run.id], MeeshoLabelJob.late_runs(account).map(&:id)
    assert_not_requested(:post, DOWNLOADED_URL)

    stub_request(:post, HISTORY_URL).to_return(history(entry("late1", 100, url: PDF)))
    assert_equal 1, MeeshoLabelJob.new.recover(account)
    label_run.reload
    assert_equal ["OK", 2, PDF, true, "b1"], [label_run.status, label_run.records, label_run.result["label_url"],
                                              label_run.result["recovered"], label_run.result["batch"]]
    assert_requested(:post, DOWNLOADED_URL, times: 1) { |req| JSON.parse(req.body)["request_id"] == "late1" }
    assert_empty MeeshoLabelJob.late_runs(account)                       # found once, never again
  end

  test "a late request Meesho says failed is not looked up again" do
    label_run.update!(status: "FAILED", result: { "batch" => "b1", "request_id" => "late2" })
    stub_request(:post, HISTORY_URL).to_return(history(entry("late2", 100, status: "FAILED")))
    assert_equal 0, MeeshoLabelJob.new.recover(account)
    assert_empty MeeshoLabelJob.late_runs(account)
    assert_nil label_run.reload.result["label_url"]
  end

end
