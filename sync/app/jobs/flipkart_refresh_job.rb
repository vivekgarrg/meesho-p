# Every 10 minutes: read each connected Flipkart Seller Hub account's dashboard,
# which checks its session and keeps it alive (tokens renewed hourly). A logged-out
# one is logged in again with its saved password — straight in when Flipkart
# allows, else the OTP is sent (and sent again, less and less often, while nobody
# enters it) and the app shows a banner asking for it. The work lives in Django
# (manage.py flipkart_refresh, meesho_app/flipkart_seller.py).
class FlipkartRefreshJob
  include Sidekiq::Job
  sidekiq_options queue: "default", retry: 0

  def perform
    result = DjangoCommand.run("flipkart_refresh", timeout: 300)
    Rails.logger.info("flipkart_refresh: #{result.to_json}")
    result
  end
end
