# Photos put through Meesho's bulk catalog upload for Bulk Listing (Django: MeeshoCatalogUpload).
class MeeshoCatalogUpload < ApplicationRecord
  self.table_name = "meesho_catalog_uploads"
  belongs_to :account, class_name: "MeeshoAccount"
  attribute :image_urls, :json
  attribute :meesho_images, :json
end
