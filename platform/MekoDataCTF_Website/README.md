# MekoDataCTF Website

Website giới thiệu và đăng ký thi MekoDataCTF — Node.js/Express, mô hình MVC, song ngữ Việt/Anh.

## Chức năng
- **Thí sinh**: đăng ký / đăng nhập bằng email; khai báo đội (tên đội, trường/khoa, SĐT, từng thành viên gồm họ tên + MSSV). Sửa được đến hạn đăng ký.
- **Ban tổ chức** (`/admin`): xem thống kê; sửa nội dung trang chủ (VI + EN); đặt hạn đăng ký, thời gian bắt đầu/kết thúc, số thành viên tối thiểu (tối đa **cố định 4 thành viên/đội**, `Setting.MAX_MEMBERS`); bật/tắt đăng ký; tìm/xem/xóa đội; **xuất Excel (.xlsx) và CSV**.
- Trang chủ: banner nền tòa ATL – ĐH Cần Thơ, đồng hồ đếm ngược, lịch thi, thể lệ, giải thưởng, hỏi đáp.

## Cài đặt & chạy
```bash
npm install
cp .env.example .env        # sửa SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run seed                # tạo tài khoản BTC + nội dung mặc định
npm run dev                 # http://localhost:3000
```
Đổi mật khẩu BTC: sửa `.env` rồi chạy lại `npm run seed`.
Khôi phục nội dung mặc định: `npm run seed -- --reset-content`.

## Quét malware khi upload

Website quét file writeup và bằng chứng sự cố qua ClamAV `clamd` trước khi lưu. Nếu dùng Docker trên **máy chạy website**, khởi động scanner bằng `docker compose -f clamav-compose.yml up -d` trong thư mục này; container cập nhật chữ ký bằng `freshclam` và chỉ công bố cổng trên `127.0.0.1:3310`. Có thể đổi cổng host bằng `MEKO_CLAMD_PORT`. Nếu cài ClamAV trực tiếp, cấu hình `clamd` lắng nghe đúng địa chỉ/cổng này và cập nhật chữ ký. TCP của `clamd` không có xác thực hay mã hóa, nên không mở cổng ra LAN/Internet.

File Compose đặt `StreamMaxLength=32M` và `AlertExceedsMax=yes` để từ chối archive vượt giới hạn quét. Nếu cài trực tiếp, đặt `StreamMaxLength` lớn hơn giới hạn upload writeup (mặc định 25 MiB) và bật `AlertExceedsMax`. Sau khi khởi động `clamd`, đợi cơ sở chữ ký được tải xong trước khi cho phép nộp file. File bị phát hiện malware nhận HTTP 422; khi scanner lỗi/không sẵn sàng nhận HTTP 503 và không được lưu. Các báo cáo sự cố chỉ có văn bản vẫn hoạt động.

Việc quét dựa trên chữ ký không đảm bảo phát hiện mọi mã độc; giữ các giới hạn dung lượng, số request và quyền truy cập hiện có. [Tài liệu giao thức ClamD](https://docs.clamav.net/manual/Usage/ClamdProtocol.html).

## Chỉ hỗ trợ desktop

Website (trang công khai, khu quản trị) chỉ nhắm **màn hình desktop**. Trang `/scoreboard` là ngoại lệ, có layout riêng và tự co theo màn hình:

- `views/layouts/main.ejs` và `views/layouts/admin.ejs` đặt `<meta name="viewport" content="width=1280">`, nên điện thoại thu nhỏ trang thay vì xếp lại bố cục.
- `body { min-width: 1200px }` trong `style.css`; khu quản trị 1180px.
- `style.css` không còn media query cho điện thoại/tablet, cũng không còn menu hamburger (`.nav-toggle`) — thanh điều hướng luôn hiện đầy đủ. Chỉ giữ `@media (prefers-reduced-motion: reduce)` vì đây là tùy chọn trợ năng.
- Khi thêm giao diện mới, không cần viết breakpoint cho điện thoại.

## Ảnh nền
Lưu ảnh tòa ATL vào **`public/images/ctu-atl.jpg`** (khoảng 1920×1080). Khi chưa có ảnh, website dùng minh họa `public/images/ctu-atl.svg`.

## Cấu trúc MVC
```
app.js            khởi tạo Express, middleware, routes
config/           kết nối SQLite, schema, nội dung mặc định, arenaMap, zodiac
models/           User, Team, Member, Setting, Content   (M)
views/            EJS: layouts (main, admin), partials, home, auth, team, admin   (V)
controllers/      home, auth, team, admin   (C)
routes/           ánh xạ URL → controller
middlewares/      auth, i18n, csrf, locals
services/         exportService (xlsx/csv), arenaService (dữ liệu World Arena)
helpers/          định dạng nội dung, ngày giờ
locales/          vi.json, en.json
public/           css (style, admin, arena, world), js, images
scripts/           seed.js (tài khoản BTC), bake-map.js (ảnh nền bản đồ)
```
Dữ liệu lưu ở `data/mekodata.db` (SQLite).

## Khu quản trị BTC (`/admin`)

- Dùng khung riêng `views/layouts/admin.ejs` + `public/css/admin.css`: sidebar cố định (Tổng quan · Danh sách đội · Thời gian thi · Nội dung trang), thanh tiêu đề có mô tả trang và chuyển VI/EN, vùng nội dung nền sáng. Không dùng ảnh nền/navbar/footer của trang công khai để bảng số liệu dễ đọc.
- `routes/admin.js` đặt `res.locals.layout = 'layouts/admin'` cho mọi route con, nên thêm trang mới chỉ cần viết phần thân.
- Thành phần dùng lại: `.a-card`, `.a-stat`, `.a-table`, `.a-pill`, `.a-btn` (primary/soft/ghost/danger), `.a-fieldset` + `.a-fields`, `.a-switch`, `.a-section` (khối nội dung song ngữ), `.a-sticky-save`.
- **Không dùng `style=""` nội tuyến** trong view: CSP của `helmet` chặn inline style, hãy thêm class vào `admin.css`.
- Giao diện quản trị hướng tới **desktop** (`min-width` 1180px).

## Tài khoản, đội và token

- **Mỗi thành viên tự đăng ký tài khoản** (email, họ tên, MSSV, mật khẩu). MSSV là duy nhất giữa các tài khoản.
- Sau khi đăng nhập, người chưa có đội thấy trang `/team` với hai lựa chọn:
  - **Tạo đội** (`POST /team/create`): người tạo là **đội trưởng** (`teams.user_id`) và là thành viên đầu tiên.
  - **Vào đội** (`POST /team/join`): nhập **token đội** 16 ký tự hex (`teams.token`) do đội trưởng gửi. Tối đa `Setting.MAX_MEMBERS` người/đội; nhập sai 10 lần trong 10 phút thì bị chặn tạm (HTTP 429).
- Token đội dùng chung cho **vào đội** và **nộp flag**: lộ token thì người ngoài vừa vào được đội (đội trưởng xóa được) vừa nộp flag hộ được, nên BTC cấp token mới ở `/admin` (rồi đồng bộ sang ForcAD).
- Đội trưởng: sửa thông tin đội, xóa thành viên, giải tán đội. Thành viên: xem đội, rời đội. Khi đóng đăng ký, mọi thay đổi đội bị khóa.
- `members.user_id` nối thành viên với tài khoản. Đội đăng ký theo cách cũ (đội trưởng nhập tay thành viên) được tự nâng cấp khi khởi động: dòng đội trưởng nối với tài khoản đội trưởng; thành viên nhập tay hiện nhãn "Chưa có tài khoản" cho đến khi người đó đăng ký với đúng MSSV và vào đội bằng token (nhận lại đúng dòng cũ). Tài khoản cũ chưa có họ tên/MSSV được yêu cầu bổ sung trước khi tạo/vào đội.
- **Token đội** 16 ký tự hex (`teams.token`, cùng định dạng `secrets.token_hex(8)` của ForcAD) dùng để **vào đội** và **nộp flag**; không còn đăng nhập trực tiếp bằng token.
- **Nộp flag** (`POST /scoreboard/submit`) nhận từ mọi tài khoản đã vào đội. Máy chủ lấy token của **đội của tài khoản đang đăng nhập** để gửi `X-Team-Token` sang ForcAD; token trong request của trình duyệt bị bỏ qua.
- BTC xem token, **cấp token mới** khi bị lộ, và khai **Tên đội trên ForcAD** ở trang chi tiết đội trong `/admin`.

### Đồng bộ token sang ForcAD

ForcAD chỉ cộng điểm khi token đội trùng với token website cấp. Website **tự đồng bộ** (`services/forcadSync.js`) khi khởi động, mỗi 60 giây, và ngay sau khi tạo/sửa đội, cấp token mới hoặc đổi "Tên đội trên ForcAD". Trạng thái của từng đội hiện ở trang quản trị đội. Chạy tay (không bắt buộc): `npm run sync:forcad` (xem trước) và `npm run sync:forcad -- --apply`.

Cấu hình, quy tắc ghép đội và cách xử lý sự cố: [docs/DONG-BO-TOKEN-FORCAD.md](../../docs/DONG-BO-TOKEN-FORCAD.md). Danh sách đội cho `labs/<lab>/lab.json`: `npm run export:lab`.

## Báo cáo sự cố trong cuộc thi

**Dành cho đội thi.** Đăng nhập, mở **Báo cáo sự cố** tại `/team/incidents`, chọn **Gửi báo cáo sự cố** và mô tả lỗi. Ngay dưới ô mô tả, chọn tệp tại **Bằng chứng đính kèm** rồi gửi báo cáo. Có thể gửi báo cáo trước và bổ sung tệp trên trang chi tiết. Mỗi báo cáo nhận tối đa 5 tệp, tối đa 2 MB/tệp, với các định dạng PNG, JPG, PDF, TXT và LOG (văn bản UTF-8). Thời điểm phát hiện dùng giờ Việt Nam (UTC+7). Hệ thống ghi riêng thời điểm gửi và lấy tên đội từ phiên đăng nhập.

**Dành cho BTC.** Mở **Sự cố cuộc thi** tại `/admin/incidents`, lọc báo cáo theo trạng thái hoặc loại sự cố, rồi mở báo cáo để phân công người xử lý, đặt mức ưu tiên và ghi lý do cập nhật. Phản hồi công khai xuất hiện trong trang sự cố của đội gửi. Ghi chú nội bộ chỉ hiển thị cho BTC. Khi BTC đánh dấu **Đã xử lý**, đội có thể xác nhận khắc phục và đóng sự cố. BTC có thể mở lại khi cần.

**Đối chiếu sau cuộc thi.** Trên trang chi tiết của BTC, tải JSON cho từng sự cố để xem thông tin đội, người gửi, lịch sử xử lý (gồm ghi chú nội bộ), các mốc thời gian và thông tin nhận dạng tệp bằng chứng. Tải nội dung tệp riêng từ trang chi tiết. Website ghi nhận vòng, tick, lab và mã bản lưu khi ForcAD cung cấp các trường này. Nếu bộ chấm mất kết nối, đội vẫn gửi được báo cáo.

Từ thư mục website, chạy `node --test tests/incidents.test.js` để kiểm tra quy trình bằng cơ sở dữ liệu SQLite trong bộ nhớ.

## World Arena / ForcAD

Chạy ForcAD trước, rồi `npm start` website và mở `http://localhost:3000/scoreboard`. `FORCAD_URL` mặc định là `http://127.0.0.1:18080`. Website cần chạy trên máy truy cập được ForcAD.

### Dữ liệu trực tiếp
- `services/arenaService.js` gom `tick-status`, `teams`, `arena` của ForcAD thành **một** trạng thái dùng chung cho mọi người xem: cache 1,5 giây, gộp các yêu cầu đồng thời, danh sách đội cache 30 giây. Số người xem không làm tăng số lần gọi ForcAD.
- `GET /scoreboard/stream` — Server-Sent Events: máy chủ hỏi ForcAD mỗi 2 giây **chỉ khi có người xem**, đẩy `event: state` ngay khi dữ liệu đổi và `event: ping` mỗi 15 giây (đồng bộ đồng hồ). Mặc định tối đa 100 kết nối, có hạn mức theo tài khoản, đội và IP khách.
- `GET /scoreboard/state` — JSON cùng nội dung, có `ETag` (trả 304 khi không đổi). `public/js/arena.js` tự chuyển sang cách này nếu SSE lỗi liên tiếp; tab ẩn thì hỏi thưa hơn.
- Mỗi gói có `now` (giờ máy chủ) để đồng hồ đếm ngược khớp hạn tick dù đồng hồ máy người xem lệch.
- Chỉ chuyển tiếp danh sách trường công khai cố định; không trả flag, token hay dữ liệu checker riêng. `/scoreboard/data/{tick-status,teams,arena}` vẫn giữ để tương thích.
- Nút nộp và script đội gọi `POST /scoreboard/submit` bằng cùng cơ chế cookie phiên và CSRF. Server lấy token ForcAD từ đội trong phiên và chuyển tiếp tới `PUT /flags/`. Mặc định mỗi đội có một lượt nộp đang xử lý và khoảng cách tối thiểu 500 ms giữa hai lượt chuyển tiếp. Khi bị giới hạn, đọc `Retry-After` từ phản hồi `429`.

### Vận hành giới hạn tải

Các giá trị cấu hình nằm trong `.env.example`. Chạy một process website để các đội dùng chung bộ đếm. Giữ ForcAD ở mạng nội bộ. Khi đặt website sau reverse proxy, bảo vệ cổng gốc ở firewall, khai báo đúng `WEBSITE_TRUSTED_PROXIES`, giới hạn kết nối và thời gian đọc header/body ở proxy, và tắt buffering cho luồng SSE.

Log `[website-traffic]` mặc định xuất mỗi phút. Theo dõi số lượt bị từ chối, số upload/SSE/nộp flag đang chạy, RAM và đĩa trống. Khi diễn tập hoặc bảo trì, có thể đặt `WEBSITE_PAUSE_CONTESTANT_UPLOADS=1` hay `WEBSITE_PAUSE_PUBLIC_SSE=1` rồi khởi động lại website. Bảng điểm của thí sinh chuyển sang polling. Xác nhận write-up 25 MiB/tệp, 200 MiB/đội và 600 MiB tổng phù hợp thể lệ trước khi mở thi.

Chạy kiểm thử cục bộ bằng `node --test tests/*.test.js`. Kiểm thử nộp flag dùng SQLite trong RAM và ForcAD giả lập trên loopback. Kịch bản diễn tập, cấu hình proxy và phương án hoàn tác nằm trong [đề xuất giới hạn tải](../../docs/DE-XUAT-GIOI-HAN-TAI-WEBSITE-MEKODATACTF.md).

### Giao diện
`/scoreboard` dùng giao diện dashboard tàu vũ trụ ở `public/arena-ui/` và `public/js/scoreboard-ui.js`. Chi tiết: [docs/SCOREBOARD-GIAO-DIEN-DASHBOARD.md](../../docs/SCOREBOARD-GIAO-DIEN-DASHBOARD.md).

### Bản đồ & linh thú (giao diện cũ, không còn hiển thị)
- **Nền 4K dựng sẵn**: `views/partials/map-terrain.ejs` (hình học trong `config/arenaMap.js`) được dựng thành `public/images/map/terrain-{1280,1920,2560,3840}.jpg` và `sea-mask.png` bằng `npm run bake:map` (dev: `@resvg/resvg-js`, `jpeg-js`). Trình duyệt chọn ảnh theo kích thước × mật độ điểm ảnh; không còn bộ lọc SVG nặng chạy lúc xem. Chỉ cần bake lại khi đổi hình học bản đồ.
- Lớp động phía trên: sóng và lấp lánh (che phần đất bằng `sea-mask.png`), tia nắng, mây, radar, lãnh thổ từng đội, căn cứ, đạn.
- **12 con giáp Việt Nam** (`config/zodiac.js`, ảnh `public/images/zodiac/`, Microsoft Fluent Emoji 3D — MIT, xem `LICENSE.txt` trong thư mục ảnh): Tý–Chuột, Sửu–Trâu, Dần–Hổ, Mão–Mèo, Thìn–Rồng, Tỵ–Rắn, Ngọ–Ngựa, Mùi–Dê, Thân–Khỉ, Dậu–Gà, Tuất–Chó, Hợi–Lợn.
- Gán con giáp **ngẫu nhiên nhưng cố định cả giải**: seed tạo lần đầu và lưu ở bảng `settings` (khóa `arena_zodiac_seed`); đội xếp theo id nhận lần lượt con giáp trong hoán vị, tối đa 12 con khác nhau. Muốn bốc thăm lại: xóa khóa này rồi restart website.
- Mỗi con có kiểu cử động riêng (nhảy, dậm chân, rình, vươn vai, bay lượn, trườn, chồm vó, gặm cỏ, mổ, vẫy) lệch nhịp ngẫu nhiên. Khi tấn công: quay về mục tiêu, lấy đà, lao tới; trúng thì nhào lộn ăn mừng + pháo giấy, đội bị trúng bật lùi chớp đỏ; bị chặn thì khiên lóe sáng, đội phòng thủ thủ thế. DOWN: nằm nghiêng, xám, bốc khói.
- 16 vùng đất (`SLOTS`); trên 8 đội tự thu nhỏ linh thú/lãnh thổ. Vùng trống hiện cờ chờ đội mới.
- Nút **Hiệu ứng động** (mặc định theo `prefers-reduced-motion`, nhớ lựa chọn); tab ẩn thì tạm dừng mọi chuyển động.
- Bản đồ chỉ dành cho desktop/máy chiếu: `.arena.war{min-width:1080px}`, không có bố cục riêng cho điện thoại.

### Backend ForcAD liên quan
`ForcAD-demo/backend/services/api/views.py` cung cấp `/api/client/arena/` chỉ đọc (TeamTasks, StolenFlags/Flags, MekodataSLA). Feed `defends` (nộp flag bị chặn) là tùy chọn: nếu ForcAD trả thì bản đồ bắn đạn bị khiên chặn. Áp dụng backend bằng `docker compose up -d --no-deps client-api` trong `ForcAD-demo`, không cần reset cuộc thi.
