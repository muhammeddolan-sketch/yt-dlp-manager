# UniGet: Tasarım Sistemi

> **Son güncelleme:** 2026-12-24
> **Yön:** Sessiz araç, "Bak ve kullan". Cam, akvaryum, kaset ve Aero denemeleri bırakıldı.

## 1. Fikir
Arşiv saniyelik kliplerden oluşur ve başlıkların çoğu işe yaramaz. Kullanıcı aradığını görüntüden bulur, sonra bir yere yapıştırır. Bu yüzden pencere iki parçadır: solda liste, sağda seçili video. Ana eylem **Dosyayı kopyala**'dır.

## 2. Renk
| Token | Açık | Koyu | Rol |
|---|---|---|---|
| `--bg` | `#ffffff` | `#14161c` | Sağ taraf, seçili satır, girişler |
| `--side` | `#eceff4` | `#1e212a` | Liste tarafı |
| `--ink` | `#161a24` | `#eceef4` | Metin |
| `--dim` | `#5b6375` | `#979eb0` | İkincil metin |
| `--rule` | `#d9dee8` | `#2b303c` | Ayırıcı, çubuk yatağı |
| `--accent` / `--on` | `#2c3fa8` / `#fff` | `#a3b1ff` / `#12163a` | Tek dolu düğme, oynatıcı çubuğu |
| `--green` / `--green-fill` | `#1d8a4b` / `#c6ebd2` | `#4fcf85` / `#1c4a31` | Yalnızca inen video |
| `--err` | `#a62b1f` | `#ff8d7d` | Yalnızca hata |

Renk videodan gelir; arayüz geri çekilir. Gölge yalnızca iletişim kutusunda vardır, bulanıklık hiç yoktur (uygulama GPU'suz çizer).

## 3. Yazı
IBM Plex Sans 400/500/600, yerel `vendor/fonts` (latin + latin-ext). Başlık 21px/600, gövde 14px, ikincil 12px. Sayılar `tabular-nums`. Etiketler cümle düzeninde; büyük harfli üst başlık yok.

## 4. Yerleşim
- Liste sütunu 392px, sağ taraf kalan alan. 760px altında yalnızca liste görünür; satır seçilince video tam pencere açılır, "Listeye dön" ile kapanır.
- Pencere başlığı uygulamanındır (36px, sürüklenebilir); sistem düğmelerinin rengi temayı izler.
- Eylemler yazıyla yazılır. Simge yalnızca oynatıcıda ve yükleme animasyonunda vardır; hepsi `app.js` içindeki `ICON` takımından gelir (20'lik ızgara, yumuşak köşe).
- Oynatıcı denetimleri görüntünün altında durur, üstünü örtmez; tam ekranda fare durunca çekilir.
- Bir ekranda tek dolu düğme bölgesi: solda İndir, sağda ana eylem.

## 5. Hareket
İndirme: satır soldan sağa yeşil dolar, büyük kapak aynı hızda griden renge döner, bitince yeşil çekilir. Bağlantı okunurken süre belli olmadığı için yeşil bir dalga geçer.

Diğer hareketler yalnızca durum bildirir: basma tepkisi, iletişim kutusu girişi (140ms). `prefers-reduced-motion` hepsini kapatır. Arayüz sesi yok.

## 6. Kurallar
- Yapıştırılan bağlantı soru sormadan iner; ayrıntı isteyen "Seçenekler"i açar.
- Yeni metin `i18n.js`'e beş dilde eklenir.
- `Ctrl+K` bağlantı kutusu, `/` arama, ok tuşları liste, `Esc` iletişim kutusunu kapatır.

## 7. Tarayıcı eklentisi
Aynı renkler ve aynı yeşil dolgu. Video üstündeki düğme alttan yukarı dolar; panel durumu tek yerde (`setState`) tutulur. Uygulama kapalıysa bunu yalnızca indirmek isteyene söyler.
