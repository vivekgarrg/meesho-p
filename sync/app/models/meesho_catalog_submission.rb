# A finished Bulk Listing sheet sent to one business's Meesho (Django: MeeshoCatalogSubmission).
class MeeshoCatalogSubmission < ApplicationRecord
  self.table_name = "meesho_catalog_submissions"
  belongs_to :account, class_name: "MeeshoAccount"
  attribute :meesho_result, :json

  # The generated sheet itself — Django's BulkListingBatch, read as it is stored.
  def sheet
    row = self.class.connection.select_one(
      self.class.sanitize_sql_array(["SELECT filename, file_data FROM bulk_listing_batches WHERE id = ?", batch_id]))
    row && [row["filename"], row["file_data"]]
  end
end
