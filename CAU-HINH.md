# Cấu hình riêng cho từng máy triển khai

Kho mã nguồn MekodataCTF sử dụng các tệp mẫu. Hãy tạo bản sao theo bảng dưới đây rồi điền thông tin của môi trường đang sử dụng. Giữ nguyên các tệp mẫu để tránh đưa thông tin đăng nhập vào Git.

| Thành phần | Tệp mẫu trong kho | Tên bản sao cùng thư mục |
| --- | --- | --- |
| Website | `platform/MekoDataCTF_Website/.env.example` | `.env` |
| ForcAD | `platform/ForcAD-demo/config.yml.example` | `config.yml` |
| Sandbox | `labs/full_rounds/provisioning/group_vars/all.yml.example` | `all.yml` |
| Khởi động trên Linux | `khoi-dong/cau-hinh.conf.example` | `cau-hinh.conf` |
| Khởi động trên Windows | `windows/cau-hinh.windows.conf.example` | `cau-hinh.windows.conf` |
| Kiểm tra dịch vụ | Các tệp `*.json.example` trong `shared/service-checker/` | Bỏ phần đuôi `.example` |

## Những giá trị cần thay

- **Website** — Tạo khóa phiên, cấu hình tài khoản quản trị, thông tin kết nối ForcAD và dịch vụ gửi thư. Địa chỉ CyberRangeCZ trong `views/scoreboard.ejs` và địa chỉ liên hệ mẫu cần được thay trước khi sử dụng.
- **ForcAD** — Đối chiếu danh sách đội, dịch vụ và lịch chấm với cuộc thi. Tệp mẫu đi kèm ForcAD chỉ minh họa cấu trúc cấu hình.
- **CyberRangeCZ** — Điền mật khẩu riêng cho từng đội và khóa dành cho ban tổ chức. Đối chiếu địa chỉ máy ảo và tên pool với môi trường đã cấp. Tạo cấu hình truy cập SSH trên máy vận hành. Các tệp truy cập của pool cũ không được phân phối cùng mã nguồn.
- **Kiểm tra dịch vụ** — Thay các địa chỉ mẫu thuộc dải `192.0.2.0/24` bằng địa chỉ dịch vụ trong môi trường của bạn.

Các cơ sở dữ liệu đang dùng, phiên đăng nhập, tệp tải lên, dữ liệu chấm thi và gói phụ thuộc đã cài cục bộ được loại ra khỏi bản mã nguồn. Tham khảo hướng dẫn của từng thành phần trong `platform/` và `khoi-dong/` trước khi triển khai.

