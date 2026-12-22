# Bộ bật/tắt MekoDataCTF

Một CLI Python chạy **giống nhau trên Linux và Windows** (tự nhận diện hệ điều hành rồi gọi đúng lệnh).

## Chạy

```bash
# Linux
./meko.sh <lệnh>

# Windows (hoặc bấm đúp meko.bat)
python meko.py <lệnh>
```

| Lệnh | Việc |
|---|---|
| `config` | In cấu hình đã tính (bài, pool, SSH…) |
| `status` | Trạng thái: hệ điều hành, Docker, collector, SSH |
| `server` | Bật toàn bộ ForcAD (Docker) + cập nhật schema |
| `stop-server` | Tắt ForcAD (giữ dữ liệu) |
| `flag` | Bật "bộ cờ": dịch vụ cờ trong Docker + collector |
| `collector start` / `stop` / `status` | Bật/dừng/xem collector |
| `gateway start` / `stop` / `status` | Tunnel SSH mở mỗi dịch vụ VM ra một cổng cục bộ (bảng cổng tự sinh) |
| `round status` / `start [lab]` / `stop` | Xem/mở/dừng round (qua switch_round.py) |
| `check` | Chạy `check` mọi bộ chấm với một đội (phải ra `DAT 101`) |
| `all` | server + flag + mở trang web |
| `bridge` | Chạy cầu nối (cho nút trên web /admin/) |
| `bridge install` / `remove` | Cài/gỡ cầu nối tự bật khi đăng nhập |

## Thứ tự một buổi thi

```
1. meko server          # bật ForcAD (Docker) — làm khi máy chủ tắt hẳn
2. meko flag            # bật dịch vụ cờ + collector   (hoặc bấm nút "Bật bộ cờ" trên /admin/)
3. meko check           # phải DAT 101 trước khi mở round
4. mở round             # web /admin/ > Điều khiển round,  hoặc  meko round start
```
`meko all` làm gộp bước 1–2 và mở trang web.

**Thứ tự bắt buộc:** ForcAD → collector bật → mở round. Mở round khi collector chưa bật thì checker trả `110`, không có cờ.

## Cấu hình

Parser và logic bridge dùng chung nằm trong `khoi-dong/`; chương trình tự chọn
cấu hình theo hệ điều hành:

| Hệ điều hành | Cấu hình | SSH của pool |
|---|---|---|
| Linux | `khoi-dong/cau-hinh.conf` | `ops/<pool>/` |
| Windows | `windows/cau-hinh.windows.conf` | `windows/ops/<pool>/` |

Hai file cấu hình dùng cùng các trường bên dưới. Compose Windows cũng truyền
cấu hình Windows vào bridge container.

```
LABS=full_rounds,full_rounds/round2    # bài trong labs/, bài đầu là bài chính
POOL=pool141                           # tên pool trong bảng trên; trống = ssh_config của lab.json bài đầu
TEST_IP=10.90.0.11                     # IP một đội để thử bộ chấm
WEB=http://127.0.0.1:18080/
```

Phần còn lại (MAIN_LAB, CHECKER_DIRS lấy từ `"name"` trong lab.json, SSH_CONFIG) **tự tính**. Khai sai thì báo lỗi rõ. Xem: `python meko.py config`.

## Nút trên web /admin/

Khung **Hệ thống bộ cờ** có hai nút: **Bật bộ cờ / Dừng bộ cờ** (dịch vụ cờ + collector) và **Thêm gateway trung gian / Dừng gateway** (tunnel SSH mở mỗi dịch vụ VM ra một cổng cục bộ, bảng cổng hiện bên dưới). Nút không bật được Docker/nginx — việc đó dùng `meko server`.

Trên Linux, từ gốc dự án chạy:

```sh
docker compose -f platform/ForcAD-demo/docker-compose.yml up -d
```

Trên Windows, dùng `windows/start-windows.ps1`; script ghép Compose overlay để
mount cấu hình và SSH Windows. Hướng dẫn chi tiết: `docs/HUONG-DAN-KHOI-DONG-WINDOWS-POOL145.md`.

Compose tự chạy `python meko.py bridge` trong service `bridge`. Admin API kết nối
nội bộ tới `bridge:18090`. Kiểm tra trạng thái bằng `docker compose ps bridge`
trong `platform/ForcAD-demo`. Collector bắt đầu khi BTC bấm **Bật bộ cờ**.

Để collector kết nối pool, đặt `MEKO_BRIDGE_SSH_KEY` trong môi trường hoặc tệp
`.env` cạnh `docker-compose.yml`, trỏ tới một tệp khóa SSH của pool trên máy chủ.
Bridge có thể khởi động trước khi cấu hình khóa. Khi chuyển từ collector cũ chạy
trên máy sang collector trong Docker, dừng collector cũ trước khi bấm **Bật bộ cờ**.

### Đổi pool

1. Kết thúc vòng hoặc dừng collector trong trang quản trị trước khi đổi pool.
2. Đặt `POOL` trong file cấu hình của hệ điều hành đang chạy (bảng trên). Pool
   cần có `management-config` với mục SSH `checker`; kiểm tra `LABS` và địa chỉ
   VM trong `lab.json` nếu pool mới dùng địa chỉ khác.
3. Cập nhật `MEKO_BRIDGE_SSH_KEY` nếu pool mới dùng khóa khác. Trên Linux, chạy
   từ `platform/ForcAD-demo`:

   ```sh
   docker compose up -d --force-recreate bridge
   ```

   Trên Windows, chạy từ gốc dự án với overlay:

   ```powershell
   docker compose -p mekodatactf-pool145 -f platform/ForcAD-demo/docker-compose.yml -f windows/compose.windows.yml up -d --force-recreate bridge
   ```

4. Kiểm tra trạng thái SSH trên trang quản trị trước khi bấm **Bật bộ cờ** và
   mở vòng. Mỗi pool có bộ `known-hosts` riêng trong dữ liệu bridge.

Gateway cục bộ vẫn được quản lý bằng lệnh `python meko.py gateway` hoặc qua
bridge chạy thủ công trên máy chủ.

Trên Linux, `admin-api` dùng `host.docker.internal` để gọi gateway chạy trên máy
chủ. Compose ánh xạ tên này bằng `host-gateway`; bridge trên máy chủ tự bind vào
gateway của Docker bridge để container truy cập được mà không mở cổng ra LAN.
Nếu Docker dùng gateway tùy chỉnh, đặt `MEKO_BRIDGE_BIND` thành địa chỉ IPv4
của gateway đó trước khi bật bridge.

Để chạy bridge trực tiếp, mở terminal trong thư mục `khoi-dong`:

```sh
python meko.py bridge
```

Giữ terminal mở trong lúc sử dụng. Nếu máy chỉ có `py` trên Windows, dùng `py -3 meko.py bridge`. Nếu Linux chỉ có `python3`, dùng `python3 meko.py bridge`. Dùng `python meko.py bridge install` nếu muốn cài tự khởi động khi đăng nhập đồ họa trên Linux hoặc đăng nhập Windows. Cài đặt này không chạy khi máy Linux headless chưa có phiên desktop; khi đó cần dùng systemd service.

## Gateway trung gian

Mở tunnel SSH qua pool (nối vào host `checker` trên mạng thi), trình diễn mỗi dịch vụ VM ra một cổng. Đội + cổng tự đọc từ `labs/<bài>/lab.json` (`teams` + `service_ports`); cổng cấp **tuần tự từ 20001** nên thêm đội bao nhiêu cũng không trùng.

Địa chỉ: `GATEWAY_BIND` trong file cấu hình theo hệ điều hành để **trống** = tự lấy IP LAN của máy (vd `10.13.135.36:20001`, truy cập được từ LAN — nhớ mở tường lửa Windows các cổng đó). Đặt `127.0.0.1` nếu chỉ muốn máy này. Bảng cổng hiện trên /admin/ và `meko gateway status`.

## Tệp

### Xuất nhật ký chiến trường JSON

Sau khi cuộc thi kết thúc và checker hoàn tất, từ gốc dự án chạy:

```bash
python khoi-dong/export_battle_log.py
# Hoặc xuất từ hồ sơ đã đóng và lưu:
python khoi-dong/export_battle_log.py --archive-id <UUID>
```

Tệp mới được tạo trong `artifacts/battle-logs/`: toàn bộ lượt nộp cờ được chấp nhận,
đội tấn công/đội sở hữu cờ, địa chỉ VM, dịch vụ, ID cờ, tick sinh cờ, thời điểm
nộp cờ theo UTC và giờ Việt Nam, SLA và health theo tick. Không giới hạn 50 sự kiện
như API chiến trường. Không xuất giá trị flag, token đội hoặc seed.

Lệnh chỉ đọc dữ liệu, không tự dừng/đóng cuộc thi và không tự chạy lúc kết thúc.
Có thể chạy giữa trận để lấy bản chụp tạm thời. Thời gian nộp cờ không phải thời
gian thực tế khai thác. Từ khi bật ghi nhật ký chi tiết, hồ sơ còn có lượt nộp
sai/trùng/hết hạn, request ID, IP kết nối, dấu thời gian xử lý, điểm cộng/trừ,
health probe, các thao tác CHECK/PUT/GET, đặt cờ và chuyển trạng thái cuộc thi.
Lượt nộp bị nginx chặn trước receiver nằm trong access log nginx, không ở JSON này.
Không ghi payload khai thác, terminal hay thời điểm thực tế lấy cờ.

Trên giao diện quản trị, nút **Tải nhật ký chiến trường JSON** xuất hiện khi vòng
đã kết thúc hoặc cuộc thi đã **Đóng và lưu hồ sơ**. Nút cần phiên đăng nhập quản trị.
Hồ sơ đã đóng dùng dữ liệu snapshot, giữ nguyên khi chơi lại; bản xuất không chứa
token đội, giá trị flag, seed hoặc dữ liệu riêng của checker. Các hồ sơ cũ vẫn tải
được nhưng không thể bổ sung lại lịch sử bị từ chối chưa từng được ghi.
Hồ sơ JSON gốc tải qua API quản trị là bản sao nội bộ, có thể chứa token và flag;
dùng bản xuất này khi cần thống kê chiến trường.

| Tệp | Vai trò |
|---|---|
| `meko.py` | CLI chính (nhận diện OS, mọi lệnh) |
| `procs.py` | Xử lý tiến trình/mở trình duyệt đa nền tảng |
| `cau_hinh.py` | Chọn cấu hình Linux/Windows và tính giá trị dùng chung |
| `host_bridge.py` | Cầu nối cho nút trên web |
| `install_bridge.py` | Cài/gỡ cầu nối tự bật |
| `meko.bat` / `meko.sh` | Tệp mỏng để bấm trên Windows / Linux |
| `cau-hinh.conf` | Cấu hình Linux |
| `windows/cau-hinh.windows.conf` | Cấu hình Windows |
| `logs/` | Nhật ký collector và cầu nối |
