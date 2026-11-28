# OKX Filo Takip Terminali (Telegram Mini App)

Poco X6 Pro ve Telegram Mini App için tasarlanmış, sıfır gizli anahtarlı (zero-secret) statik arayüz.

## Güvenlik Mimarisi
- Bu repoda **hiçbir API anahtarı, Bot Token, Google Sheet ID veya bakiye verisi bulunmaz**.
- Tüm veriler Google Apps Script JSON API'den çekilir ve her istekte Telegram `initData` HMAC-SHA256 imzası ile yalnızca yetkili kullanıcı doğrulanır.
- Canlı fiyatlar doğrudan OKX V5 Public API üzerinden 15 saniyede bir okunur.
