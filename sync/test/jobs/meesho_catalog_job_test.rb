require "test_helper"

class MeeshoCatalogJobTest < ActiveSupport::TestCase
  M = "https://supplier.meesho.com/api/cataloging"
  PREFETCH = "https://supplier.meesho.com/api/container/supplier/prefetch-supply-data"
  PHOTO = "https://img.example.com/rudam/Bottle-1.jpg"
  PHOTO2 = "https://img.example.com/rudam/Bottle-2.png"
  SHEET = "https://storage.googleapis.com/meesho/prefill/Prefilled-Template_4313711_12714.xlsx?sig=1"

  ASKED = "1797599984433-ui-12714-1-4313711-EXTERNAL"   # the id Meesho gives a prefill request

  def account
    @account ||= begin
      a = make_account(status: "ACTIVE", supplier_id: "4313711", supplier_identifier: "xzvey", supplier_name: "Rudam")
      a.cookies = { "connect.sid" => "sess" }
      a.save!
      a
    end
  end

  def job
    j = MeeshoCatalogJob.new
    j.define_singleton_method(:sleep) { |*| nil }
    j
  end

  # The runs a run queued (photo chunks, looks for the sheet), done in turn — as Sidekiq would.
  def drain(limit = 60)
    limit.times do
      queued = MeeshoCatalogJob.jobs.shift or return
      job.perform(*queued["args"])
    end
    flunk "runs kept queuing"
  end

  def json(body) = { status: 200, headers: { "Content-Type" => "application/json" }, body: body.to_json }

  def upload_row(**attrs)
    MeeshoCatalogUpload.create!({ business_id: 1, account_id: account.id, sscat_id: 12714, category_label: "Bottles",
                                  image_urls: [PHOTO, PHOTO2], meesho_images: [], status: "PREFILLING", message: "",
                                  template_url: "" }.merge(attrs))
  end

  setup do
    MeeshoCatalogJob.jobs.clear
    stub_request(:post, PREFETCH).to_return(json(data: { supplier: { name: "Rudam", email: "seller@example.com" } }))
  end

  test "photos go to Meesho, each with its own link kept in order, Meesho's prefilled sheet for the category is made and kept" do
    stub_request(:get, PHOTO).to_return(status: 200, body: "jpgbytes")
    stub_request(:get, PHOTO2).to_return(status: 200, body: "pngbytes")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return do |req|
      n = req.body[/Bottle-(\d)/, 1]                                   # the photos go side by side, in any order
      json(data: { url: "https://upload.meeshosupplyassets.com/cataloging/#{n}/Bottle-#{n}.#{n == '1' ? 'jpg' : 'png'}" })
    end
    stub_request(:post, "#{M}/bulkCatalogUpload/initiatePrefillRequest").to_return(json(request_id: ASKED, total: 2, success: 2))
    stub_request(:post, "#{M}/bulkCatalogUpload/generatePrefillTemplate").to_return(json(success: true))
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData")
      .to_return(json(data: { status: "IN_PROGRESS" }), json(data: { status: "COMPLETED", file_url: SHEET }))
    stub_request(:get, SHEET).to_return(status: 200, body: "xlsxbytes")
    ack = stub_request(:post, "#{M}/bulkCatalogUpload/acknowledgeDownloadRequest").to_return(json(success: true))
    up = upload_row
    run = account.runs.create!(kind: "CATALOG", trigger: "MANUAL")

    job.perform(account.id, run.id, "prefill", up.id)
    assert_empty MeeshoCatalogJob.jobs                                # made within the first looks: no other run needed

    up.reload
    assert_equal "READY", up.status, up.message
    assert_equal %w[https://upload.meeshosupplyassets.com/cataloging/1/Bottle-1.jpg
                    https://upload.meeshosupplyassets.com/cataloging/2/Bottle-2.png], up.meesho_images
    assert_equal "xlsxbytes", up.template_file
    assert_equal "OK", run.reload.status
    assert_requested(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages", times: 2) do |req|
      req.headers["Content-Type"].start_with?("multipart/form-data; boundary=") && req.body.include?('name="data"') &&
        req.headers["Identifier"] == "xzvey" && req.headers["Client-Package-Version"] == "1.0.5"
    end
    assert_requested(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages") { |req| req.body.include?('filename="Bottle-2.png"') && req.body.include?("Content-Type: image/png") }
    assert_requested(:post, "#{M}/bulkCatalogUpload/initiatePrefillRequest") do |req|
      b = JSON.parse(req.body)
      b.values_at("user_id", "supplier_id", "sscat_id", "scale_id", "is_npp_variant") == ["seller@example.com", 4313711, 12714, 1, true] &&
        b["prefill_requests"] == [{ "front_image_url" => up.meesho_images[0], "group_id" => 1, "row_number" => 2 },
                                  { "front_image_url" => up.meesho_images[1], "group_id" => 1, "row_number" => 3 }]
    end
    assert_requested(:post, "#{M}/bulkCatalogUpload/generatePrefillTemplate") do |req|
      b = JSON.parse(req.body)
      b["sub_sub_category_id"] == 12714 && b["request_id"] == ASKED && b["wdrp_enabled"] == true
    end
    assert_requested(ack)
    # Meesho's cookies never go to the photo or sheet hosts.
    assert_requested(:get, PHOTO) { |req| req.headers["Cookie"].nil? }
  end

  test "a run asked again doesn't upload photos Meesho already has" do
    stub_request(:get, PHOTO2).to_return(status: 200, body: "pngbytes")
    img = stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/2.png" }))
    stub_request(:post, %r{#{M}/bulkCatalogUpload/(initiatePrefillRequest|generatePrefillTemplate|acknowledgeDownloadRequest)}).to_return(json(request_id: ASKED))
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData").to_return(json({}), json(data: { url: SHEET }))
    stub_request(:get, SHEET).to_return(status: 200, body: "x")
    up = upload_row(meesho_images: ["https://u/1.jpg"])
    job.perform(account.id, nil, "prefill", up.id)
    drain
    assert_requested(img, times: 1)
    assert_equal ["https://u/1.jpg", "https://u/2.png"], up.reload.meesho_images
  end

  test "no request id from Meesho: said so, and the sheet isn't asked for with a made-up one" do
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/1.jpg" }))
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData").to_return(json({}))
    stub_request(:post, "#{M}/bulkCatalogUpload/initiatePrefillRequest").to_return(json({}))
    generate = stub_request(:post, "#{M}/bulkCatalogUpload/generatePrefillTemplate").to_return(json({}))
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    assert_not_requested(generate)
    assert_equal "FAILED", up.reload.status
    assert_match(/gave no request id/, up.message)
  end

  test "Meesho failing to make the sheet says so" do
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/1.jpg" }))
    stub_request(:post, %r{#{M}/bulkCatalogUpload/(initiatePrefillRequest|generatePrefillTemplate)}).to_return(json(request_id: ASKED))
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData").to_return(json(data: { status: "FAILED", message: "Images not clear" }))
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    drain
    up.reload
    assert_equal "FAILED", up.status
    assert_match(/couldn't make the sheet — Images not clear/, up.message)
  end

  test "many photos go up a chunk per run, so no worker thread is held for long" do
    urls = (1..(MeeshoCatalogJob::CHUNK + 5)).map { |i| "https://img.example.com/rudam/p#{i}.jpg" }
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    n = 0
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return { json(data: { url: "https://u/#{n += 1}.jpg" }) }
    stub_request(:post, %r{#{M}/bulkCatalogUpload/(initiatePrefillRequest|generatePrefillTemplate|acknowledgeDownloadRequest)}).to_return(json(request_id: ASKED))
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData").to_return(json({}), json(data: { url: SHEET }))
    stub_request(:get, SHEET).to_return(status: 200, body: "x")
    up = upload_row(image_urls: urls)
    job.perform(account.id, nil, "prefill", up.id)
    assert_equal MeeshoCatalogJob::CHUNK, up.reload.meesho_images.size
    assert_equal ["prefill", up.id], MeeshoCatalogJob.jobs.last["args"][2, 2]
    drain
    assert_equal "READY", up.reload.status, up.message
    assert_equal urls.size, up.meesho_images.compact.size
  end

  test "a sheet Meesho made earlier is acknowledged and never taken for this one" do
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/1.jpg" }))
    stub_request(:post, %r{#{M}/bulkCatalogUpload/(initiatePrefillRequest|generatePrefillTemplate)}).to_return(json(request_id: ASKED))
    ack = stub_request(:post, "#{M}/bulkCatalogUpload/acknowledgeDownloadRequest").to_return(json({}))
    old = "https://storage.googleapis.com/meesho/prefill/old.xlsx"
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData")
      .to_return(json(data: { url: old }), json(data: { url: old }), json(data: { url: SHEET }))
    stub_request(:get, SHEET).to_return(status: 200, body: "new")
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    drain
    assert_equal ["READY", "new"], [up.reload.status, up.template_file]
    assert_requested(ack, times: 2)
  end

  test "Meesho never making the sheet stops after the last look" do
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData").to_return(json(data: { status: "IN_PROGRESS" }))
    up = upload_row(meesho_images: ["https://u/1.jpg", "https://u/2.jpg"])
    job.perform(account.id, nil, "poll", up.id, MeeshoCatalogJob::POLL_TIMES - 1)
    assert_equal "FAILED", up.reload.status
    assert_match(/after six minutes/, up.message)
    assert_empty MeeshoCatalogJob.jobs
  end

  test "a photo that can't be downloaded fails the run, naming it" do
    stub_request(:get, PHOTO).to_return(status: 404)
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    assert_equal "FAILED", up.reload.status
    assert_match(/couldn't download img.example.com.*404/, up.message)
  end

  test "the finished sheet goes to the business's Meesho, and Meesho's check of it is followed" do
    id = ActiveRecord::Base.connection.insert("INSERT INTO bulk_listing_batches (filename, file_data) VALUES ('SKU-1.xlsx', 'sheetbytes')")
    sub = MeeshoCatalogSubmission.create!(batch_id: id, account_id: account.id, sscat_id: 12714, status: "QUEUED",
                                          message: "", file_ref_id: "", meesho_status: "")
    stub_request(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate").to_return(json(data: { file_ref_id: "F77" }))
    job.perform(account.id, nil, "upload", sub.id)
    sub.reload
    assert_equal ["UPLOADED", "F77"], [sub.status, sub.file_ref_id]
    assert_requested(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate") do |req|
      b = req.body
      b.include?('filename="SKU-1.xlsx"') && b.include?("sheetbytes") && b.include?(%(name="sub_sub_category_id"\r\n\r\n12714)) &&
        b.include?(%(name="supplier_id"\r\n\r\n4313711)) && b.include?(%(name="uploaded_by"\r\n\r\nseller@example.com)) &&
        b.include?(%(name="uploaded_by_supplier"\r\n\r\ntrue))
    end
    assert_equal [account.id, nil, "status", sub.id, 0], MeeshoCatalogJob.jobs.last["args"]

    stub_request(:post, "#{M}/bulkCatalogUpload/fetchBulkCatalogsListV2")
      .to_return(json(data: { files: [{ file_ref_id: "F12", file_status: "QC_PASSED" }, { file_ref_id: "F77", file_status: "QC_IN_PROGRESS" }] }),
                 json(data: { files: [{ file_ref_id: "F77", file_status: "QC_PASSED", success_count: 2 }] }))
    MeeshoCatalogJob.jobs.clear
    job.perform(account.id, nil, "status", sub.id, 0)
    assert_equal "QC_IN_PROGRESS", sub.reload.meesho_status
    assert_equal 1, MeeshoCatalogJob.jobs.size                       # still going: read again later
    MeeshoCatalogJob.jobs.clear
    job.perform(account.id, nil, "status", sub.id, 1)
    assert_equal "QC_PASSED", sub.reload.meesho_status
    assert_empty MeeshoCatalogJob.jobs
  end

  test "a sheet Meesho refuses is marked failed with its reason" do
    id = ActiveRecord::Base.connection.insert("INSERT INTO bulk_listing_batches (filename, file_data) VALUES ('a.xlsx', 'x')")
    sub = MeeshoCatalogSubmission.create!(batch_id: id, account_id: account.id, sscat_id: 1, status: "QUEUED",
                                          message: "", file_ref_id: "", meesho_status: "")
    stub_request(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate").to_return(json(success: false, message: "Wrong template"))
    job.perform(account.id, nil, "upload", sub.id)
    assert_equal "FAILED", sub.reload.status
    assert_match(/Wrong template/, sub.message)
  end

  test "categories are kept for the picker" do
    stub_request(:get, %r{#{M}/bulkCatalogUpload/fetchCategoryTreeOld/v2}).to_return(json(data: [{ id: 1, name: "Home" }]))
    stub_request(:get, %r{#{M}/catalog-upload/fetch-your-categories-list/v2}).to_return(json(data: [{ id: 12714 }]))
    job.perform(account.id, nil, "categories")
    assert_equal({ "data" => [{ "id" => 1, "name" => "Home" }] },
                 MeeshoSyncSnapshot.find_by(account_id: account.id, endpoint: "catalog_category_tree").payload)
  end

  test "a step of an earlier run, still waiting when Try again started a new one, does nothing" do
    img = stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages")
    up = upload_row
    old = account.runs.create!(kind: "CATALOG", trigger: "MANUAL", result: { "step" => "prefill", "record_id" => up.id })
    account.runs.create!(kind: "CATALOG", trigger: "MANUAL", result: { "step" => "prefill", "record_id" => up.id + 1 })   # another upload's
    account.runs.create!(kind: "CATALOG", trigger: "MANUAL", result: { "step" => "prefill", "record_id" => up.id })    # Try again
    job.perform(account.id, old.id, "prefill", up.id)
    assert_match(/Superseded/, old.reload.message)
    assert_not_requested(img)
    assert_equal "PREFILLING", up.reload.status                    # the new run carries it
  end

  test "a photo Meesho answers with a temporary problem is asked once more" do
    stub_request(:get, PHOTO).to_return(status: 200, body: "jpg")
    stub_request(:get, PHOTO2).to_return(status: 200, body: "png")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages")
      .to_return({ status: 502, body: "Bad gateway" }).then.to_return { |req| json(data: { url: "https://u/#{req.body[/Bottle-\d\.\w+/]}" }) }
    stub_request(:post, %r{#{M}/bulkCatalogUpload/}).to_return(json({}))
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    assert_equal ["https://u/Bottle-1.jpg", "https://u/Bottle-2.png"], up.reload.meesho_images, up.message
  end

  def submission(name = "ZZ-1.xlsx")
    id = ActiveRecord::Base.connection.insert("INSERT INTO bulk_listing_batches (filename, file_data) VALUES ('#{name}', 'x')")
    MeeshoCatalogSubmission.create!(batch_id: id, account_id: account.id, sscat_id: 1, status: "QUEUED",
                                    message: "", file_ref_id: "", meesho_status: "")
  end

  test "a sheet Meesho kept though its gateway answered 504 is found in its uploads — sent once, not called failed" do
    sub = submission
    upload = stub_request(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate").to_return(status: 504, body: "Gateway Timeout")
    job.perform(account.id, nil, "upload", sub.id)
    assert_equal "UPLOADING", sub.reload.status, sub.message
    assert_match(/looking for the sheet/, sub.message)
    assert_equal [account.id, nil, "status", sub.id, 0], MeeshoCatalogJob.jobs.last["args"]

    stub_request(:post, "#{M}/bulkCatalogUpload/fetchBulkCatalogsListV2")
      .to_return(json(data: { files: [{ file_ref_id: "OLD", file_name: "other.xlsx", file_status: "QC_FAILED" },
                                      { file_ref_id: "F9", file_name: "ZZ-1.xlsx", file_status: "QC_IN_PROGRESS" }] }))
    MeeshoCatalogJob.jobs.clear
    job.perform(account.id, nil, "status", sub.id, 0)
    sub.reload
    assert_equal ["UPLOADED", "F9", "QC_IN_PROGRESS"], [sub.status, sub.file_ref_id, sub.meesho_status]  # not the older failed file
    assert_equal 1, MeeshoCatalogJob.jobs.size
    assert_requested upload, times: 1
  end

  test "a sheet with no clear answer that never shows in Meesho's uploads is said so after the last look" do
    sub = submission
    stub_request(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate").to_return(status: 502, body: "Bad gateway")
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchBulkCatalogsListV2")
      .to_return(json(data: { files: [{ file_ref_id: "OLD", file_name: "other.xlsx", file_status: "QC_FAILED" }] }))
    job.perform(account.id, nil, "upload", sub.id)
    drain
    sub.reload
    assert_equal "FAILED", sub.status
    assert_match(/don't show the sheet/, sub.message)
    assert_requested :post, "#{M}/bulkCatalogUpload/UploadBulkTemplate", times: 1
    assert_requested :post, "#{M}/bulkCatalogUpload/fetchBulkCatalogsListV2", times: MeeshoCatalogJob::LOOKS
  end

  test "Meesho's list failing once doesn't stop following its check" do
    sub = submission
    sub.update!(status: "UPLOADED", file_ref_id: "F5")
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchBulkCatalogsListV2")
      .to_return({ status: 502, body: "Bad gateway" }, json(data: { files: [{ file_ref_id: "F5", file_status: "QC_PASSED" }] }))
    job.perform(account.id, nil, "status", sub.id, 0)
    assert_equal "UPLOADED", sub.reload.status
    assert_equal 1, MeeshoCatalogJob.jobs.size                       # looked at again later
    drain
    assert_equal ["UPLOADED", "QC_PASSED"], [sub.reload.status, sub.meesho_status]
  end

  test "a sheet already sent isn't sent again by a repeated run" do
    sub = submission
    sub.update!(status: "UPLOADED", file_ref_id: "F5")
    upload = stub_request(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate")
    job.perform(account.id, nil, "upload", sub.id)
    assert_not_requested upload
  end

  test "the sheet's upload waits longer for Meesho than other calls" do
    sub = submission
    seen = nil
    MeeshoClient.prepend(Module.new { define_method(:post_form) { |path, fields, headers: {}, timeout: 30| seen = timeout; super(path, fields, headers: headers, timeout: timeout) } })
    stub_request(:post, "#{M}/bulkCatalogUpload/UploadBulkTemplate").to_return(json(data: { file_ref_id: "F1" }))
    job.perform(account.id, nil, "upload", sub.id)
    assert_equal MeeshoCatalogJob::UPLOAD_WAIT, seen
  end

  test "Meesho's '400 — Unknown file status' while it starts on the sheet is waited out, not called a failure" do
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/1.jpg" }))
    stub_request(:post, %r{#{M}/bulkCatalogUpload/(initiatePrefillRequest|generatePrefillTemplate|acknowledgeDownloadRequest)}).to_return(json(request_id: ASKED))
    unknown = { status: 400, headers: { "Content-Type" => "application/json" }, body: { message: "Unknown file status" }.to_json }
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData")
      .to_return(unknown, unknown, unknown, { status: 502, body: "Bad gateway" }, json(data: { url: SHEET }))
    stub_request(:get, SHEET).to_return(status: 200, body: "xlsx")
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    drain
    assert_equal "READY", up.reload.status, up.message
    assert_equal "xlsx", up.template_file
  end

  test "any other refusal while polling for the sheet still fails, with Meesho's reason" do
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/1.jpg" }))
    stub_request(:post, %r{#{M}/bulkCatalogUpload/(initiatePrefillRequest|generatePrefillTemplate)}).to_return(json(request_id: ASKED))
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData")
      .to_return(json({}), { status: 400, headers: { "Content-Type" => "application/json" }, body: { message: "Invalid sscat" }.to_json })
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    drain
    assert_equal "FAILED", up.reload.status
    assert_match(/HTTP 400.*Invalid sscat.*\[fetchPrefillPollingData\]/, up.message)
  end

  test "a sheet Meesho is slow over is followed by booked runs after the first looks, the sync run still going" do
    stub_request(:post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData").to_return(json(data: { status: "IN_PROGRESS" }))
    up = upload_row(meesho_images: ["https://u/1.jpg", "https://u/2.jpg"])
    run = account.runs.create!(kind: "CATALOG", trigger: "MANUAL")
    job.perform(account.id, run.id, "poll", up.id, 0)
    assert_equal ["RUNNING", "PREFILLING"], [run.reload.status, up.reload.status]
    assert_equal ["poll", up.id, MeeshoCatalogJob::QUICK_LOOKS], MeeshoCatalogJob.jobs.last["args"][2, 3]
    assert_requested :post, "#{M}/bulkCatalogUpload/fetchPrefillPollingData", times: MeeshoCatalogJob::QUICK_LOOKS
  end

  test "photos go several at a time, never more than PARALLEL" do
    urls = (1..12).map { |i| "https://img.example.com/rudam/p#{i}.jpg" }
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    lock, now, most = Mutex.new, 0, 0
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return do |req|
      lock.synchronize { most = [most, now += 1].max }
      Kernel.sleep 0.02
      lock.synchronize { now -= 1 }
      json(data: { url: "https://u/#{req.body[/p\d+\.jpg/]}" })
    end
    stub_request(:post, %r{#{M}/bulkCatalogUpload/}).to_return(json({}))
    up = upload_row(image_urls: urls)
    job.perform(account.id, nil, "prefill", up.id)
    assert_equal (1..12).map { |i| "https://u/p#{i}.jpg" }, up.reload.meesho_images
    assert_operator most, :<=, MeeshoCatalogJob::PARALLEL
    assert_operator most, :>, 1
  end

  test "a session that lapsed mid-photos is logged in again once, and only the photos left are sent" do
    stub_request(:get, /img.example.com/).to_return(status: 200, body: "b")
    logins = 0
    good = MeeshoClient.new(account, cookies: { "connect.sid" => "new" })
    was = MeeshoLoginJob.method(:login!)
    MeeshoLoginJob.define_singleton_method(:login!) { |_a| logins += 1; good }
    img = stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return do |req|
      req.headers["Cookie"].to_s.include?("=new") ? json(data: { url: "https://u/#{req.body[/Bottle-\d/]}" }) : { status: 401, body: "" }
    end
    stub_request(:post, %r{#{M}/bulkCatalogUpload/}).to_return(json({}))
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    assert_equal ["https://u/Bottle-1", "https://u/Bottle-2"], up.reload.meesho_images, up.message
    assert_equal 1, logins
    assert_requested img, at_least_times: 3
  ensure
    MeeshoLoginJob.define_singleton_method(:login!, was)
  end

  test "a photo that fails keeps the links of those that made it" do
    stub_request(:get, PHOTO).to_return(status: 200, body: "jpg")
    stub_request(:get, PHOTO2).to_return(status: 404)
    stub_request(:post, "#{M}/singleCatalogUpload/uploadSingleCatalogImages").to_return(json(data: { url: "https://u/1.jpg" }))
    up = upload_row
    job.perform(account.id, nil, "prefill", up.id)
    assert_equal "FAILED", up.reload.status
    assert_equal "https://u/1.jpg", up.meesho_images[0]
  end

  test "catalog work runs on its own queue" do
    assert_equal "catalog", MeeshoCatalogJob.get_sidekiq_options["queue"]
  end
end
