# Dashboard QCO: cách lấy và tính số liệu

Tài liệu này giải thích trang **Dashboard Báo Cáo QCO** (`/dashboard`) lấy số từ
HiPro, Hi-Garment và QCO như thế nào, và mỗi con số được tính ra sao.

Code liên quan:

| File | Vai trò |
|---|---|
| `backend/src/modules/dashboard/dashboard.repository.js` | Truy vấn HiPro, Hi-Garment, `tb_plan` |
| `backend/src/modules/dashboard/dashboard.service.js` | Tìm lần chuyển đổi, ghép người phụ trách, tính chỉ số |
| `frontend/src/pages/dashboard/dashboardData.js` | Gọi API, tính KPI, tổng hợp nhóm, xếp loại |
| `frontend/src/pages/dashboard/DashboardPage.jsx` | Hiển thị |
| `frontend/src/pages/dashboard/PeriodPicker.jsx` | Chọn kỳ báo cáo |

API: `GET /api/dashboard/changeovers?from=YYYY-MM-DD&to=YYYY-MM-DD`. Bỏ trống
`from` / `to` thì kỳ mặc định là từ đầu tháng tới hôm nay. Kỳ dài tối đa một năm.

---

## Ba nguồn dữ liệu

| Nguồn | Bảng | Lấy gì |
|---|---|---|
| **HiPro** (Hiline) | `HiPro.dbo.BaoCao_NangSuat_Ngay` | Mỗi ngày, mỗi chuyền: đang may mã nào, kế hoạch, luỹ kế, may trong ngày |
| **IT_VLH** (Hiline) | `IT_VLH.dbo.NV_SoDoChuyen_DinhMuc_History` | SAM và T (`GioLamViec`) **chốt theo từng ngày** của mỗi chuyền, có từ 29/10/2026 |
| **HiPro** (Hiline) | `HiPro.dbo.NV_SoDoChuyen_KhaiBaoDinhMuc` | SAM và T khai báo hiện tại, chỉ dùng khi không có bản chốt ngày |
| **Hi-Garment** (eGMF) | `eGMF.dbo.Kiem_Tra_Nhap_Kho_Log` | Nhập kho theo chuyền + mã, từng ngày |
| **Hi-Garment** (eGMF) | `OMM_KeHoachThang` + `OMM_PO_ChiTiet`, `OMM_PO`, `OMM_DonHang`, `HiPro.dbo.DM_Chuyen` | Kế hoạch: KHT nào, mã gì, chuyền nào, ngày vào chuyền kế hoạch, ở **mọi tình trạng** (kể cả đã chạy xong) |
| **report_mitsu** (MySQL, cùng máy chủ QCO) | `Kiem_Lan_2` + `MaHang_PO`, `PO_Dep` | Số quét code lần 2 (c2) theo chuyền + mã, từng ngày — thay nhập kho cho hàng MITSU |
| **QCO** | `qco_database.tb_plan` | Ai phụ trách KHT nào, KHT nào là mã lặp lại (từ trang Phân công) |

HiPro và Hi-Garment chỉ được **đọc** (`WITH (NOLOCK)`). QCO không ghi gì vào hai
hệ thống này.

---

## Bước 1: Đọc báo cáo năng suất ngày (HiPro)

`BaoCao_NangSuat_Ngay` là bảng "xoay": mỗi ngày có 20 dòng (cột `STT`), mỗi
chuyền là một cột (`line1`, `line2`, … `line1003`). QCO đọc 6 dòng:

| STT | Tên dòng | Ví dụ chuyền 25, ngày 03/11 |
|---|---|---|
| 1 | Mã Hàng | `BM078LP##578dd3##29-Oct` → lấy phần trước `##` là **BM078LP** |
| 2 | Kế hoạch của mã đang chạy | 1280 |
| 3 | Luỹ kế may ra của mã đang chạy | 1148 |
| 16 | Định mức trong ngày (Hiline tự tính) | dùng làm Đ của ngày 2, 3 |
| 17 | May trong ngày | 246 |
| 20 | Tỉ lệ (Hiline tự tính) | 53% — chỉ để đối chiếu, không dùng tính |

Code trải bảng ra thành từng ô (ngày, chuyền, mã, kế hoạch, luỹ kế, số may, tỉ lệ). Ngày chuyền
không may (số may = 0, ví dụ Chủ nhật) thì bỏ.

Khoảng đọc rộng hơn kỳ báo cáo:

- Lùi **40 ngày** trước đầu kỳ, để biết mã đã chạy từ trước chưa.
- Tiến **14 ngày** sau cuối kỳ, để có đủ ngày 2 và ngày 3.
- Đọc từ **6 tháng** trước để vẽ biểu đồ xu hướng.

---

## Bước 2: Tìm ngày chuyển đổi (n1)

Trên mỗi chuyền, xếp các ngày làm việc theo thứ tự. Ngày **n1** là ngày báo cáo
đổi sang mã mới và thoả **cả hai** điều kiện:

1. **Mã mới chưa xuất hiện trong 10 ngày làm việc trước.** Lọc chuyền chạy song
   song hai mã (ví dụ chuyền 1 báo cáo ghi qua lại AP503MJ ↔ AP768LJ hằng ngày).
2. **B1: mã cũ sắp hết** — số còn lại **(a)** < may trong ngày hôm trước **(b)**.
   - a = kế hoạch − luỹ kế (STT 2 − STT 3) của ngày làm việc trước n1.
   - b = may trong ngày (STT 17) của ngày làm việc trước n1.
   - Điều kiện này lọc trường hợp đổi mã khi mã cũ còn nhiều (chưa phải chuyển
     đổi thật). Riêng điều kiện a < b thì không đủ: kế hoạch tính lại mỗi khi
     sang đợt PO mới trong cùng một mã, nên phải kèm điều kiện 1.

Ví dụ:

- **Chuyền 25:** ngày 03/11 BM078LP còn 1280 − 1148 = **132** < may 03/11
  **246** → n1 = **04/11** (BM077LP).
- **Chuyền 3:** ngày 06/11 BM079MJ còn 1424 − 1396 = **28** < may **513** →
  n1 = **07/11** (6018206).

Ngoài ra:

- **Mã chỉ hiện 1–2 ngày** rồi chuyền may mã khác suốt sau đó (ít nhất 3 ngày
  làm việc): báo cáo ghi nhầm hoặc may chen vài chiếc, nên bỏ.
- Ngày đầu tiên có số liệu của một chuyền không được tính là chuyển đổi.

**Ngày 1/2/3** là 3 ngày làm việc đầu tiên chuyền may mã mới, tính từ n1 (tìm
trong 10 ngày làm việc).

## Bước 2b: Hiệu suất ngày 1, 2, 3

Hiệu suất ngày = **nhập kho mã mới trong ngày (n) / định mức (Đ)**.

| | Định mức Đ |
|---|---|
| Ngày 1 (B2) | Đ = (T − t⁻) / SAM, với t⁻ = a / b × T là thời gian chuyền còn may mã cũ. Mã cũ đã hết (a ≤ 0) thì t⁻ = 0 |
| Ngày 2, 3 | Đ = định mức trong ngày của báo cáo Hiline (STT 16) |

- **T** (chỉ dùng cho ngày 1, đơn vị giây) lấy bản **chốt đúng ngày n1** của
  chuyền trong `IT_VLH.dbo.NV_SoDoChuyen_DinhMuc_History` (cột `GioLamViec`),
  với điều kiện mã của bản chốt là mã mới. Hiline chụp bảng này mỗi sáng cho
  ngày hôm trước.
- **SAM** lấy khai báo **hiện tại** (`HiPro...KhaiBaoDinhMuc`). SAM trong bản
  chốt có thể là số nhập sai rồi sửa sau (C15 AU778MST ngày 14/11 ghi 1968,
  từ 16/11 là 1350).
  - Khai báo hiện tại (`HiPro...KhaiBaoDinhMuc`, cột `SoLaoDong` là T) bị ghi
    đè mỗi ngày theo lao động có mặt, nên chỉ dùng khi không có bản chốt (các
    lượt trước 29/10/2026). Tooltip ghi rõ nguồn.
  - Không có cả hai → hiệu suất ngày 1 "—".
- **Định mức trong ngày** (ngày 2, 3) Hiline tính lại mỗi ngày, nên khác nhau
  giữa các ngày (ví dụ chuyền 15 AU778MST: 745 ngày 16/11, 757 ngày 17/11),
  không bằng T / SAM.
- **n (nhập kho)** từ nhật ký quét nhập kho eGMF. Nhật ký ghi luỹ kế theo
  (chuyền, đơn hàng, cụm PO), nên nhập kho trong ngày = luỹ kế cuối ngày − luỹ
  kế lần quét trước.
- **Hàng MITSU, cả 3 ngày:** n = **số quét code lần 2 (c2)** của mã mới trong
  ngày, không lấy nhập kho. Mã là hàng MITSU khi khách hàng của đơn hàng eGMF
  (`OMM_DonHang` → `Lib_KhachHang.TenNgan`) có chữ "MITSU". c2 lấy từ
  `report_mitsu.Kiem_Lan_2.nhanslkiem`, nối mã theo `MaHang_PO.mahang_higament`
  và chuyền theo `PO_Dep.machuyen` (giống erp-dashboard). Ngày n1 thường quét cả
  mã cũ lẫn mã mới, chỉ lấy dòng mã mới — ví dụ C16 05/11: 326N029B 370,
  **327N029B 130** → n = 130. Nhập kho
  hàng MITSU còn hay quét dưới mã cũ (326N029B), nên không dùng. Dò số: `docs/dashboard-kiem-tra-mitsu.sql` (chạy bên MySQL).
- **Ngày không có số quét** (không có nhập kho, hoặc không có c2 với hàng
  MITSU) thì **n = 0**, hiệu suất 0%. Không lấy tạm số may ra của Hiline. Nhập
  kho thường trễ, nên ngày gần nhất có thể còn 0% cho tới khi kho quét.

Ví dụ chuyền 15, AU778MST, n1 = 14/11 vì ngày 13/11 mã cũ AM032MST còn
318 < may 460. T chốt ngày 14/11 = 647.099 s, SAM khai báo = 1350 s:

| | Tính | Kết quả |
|---|---|---|
| t⁻ | 318 / 460 × 647.099 | ≈ 447.340 s |
| Đ ngày 1 | (647.099 − 447.340) / 1350 | ≈ 148 |
| Ngày 1 (14/11) | nhập kho 109 / 148 | **74%** |
| Ngày 2 (16/11) | nhập kho 530 / định mức trong ngày 745 | **71%** |
| Ngày 3 (17/11) | nhập kho 536 / định mức trong ngày 757 | 70,8% → **71%** |

Ngày 15/11 là chủ nhật (không may) nên ngày 2 là 16/11. Nhập kho ngày 17/11
gồm 446 của cụm PO 050-051 và 90 của cụm 052-055.

Trên dashboard:

- Rê chuột vào **ngày chuyển đổi**: xem 3 ngày, a và b của mã cũ, SAM, T, t⁻.
- Rê chuột vào **ô %**: xem n / Đ, nguồn số (nhập kho, quét code lần 2, hay chưa có số quét) và tỉ lệ
  Hiline để đối chiếu.

---

## Bước 3: Ghép với kế hoạch Hi-Garment và người phụ trách

1. Lấy mọi KHT (`isGoc = 0`, **mọi tình trạng**) trên các chuyền, gom các KHT
   **liên tiếp cùng mã trên cùng chuyền** (xếp theo thời điểm vào chuyền kế
   hoạch) thành một **lượt**. Đây là cùng cách gom như trang Phân công.
2. Với mỗi lần chuyển đổi, tìm lượt cùng chuyền, cùng mã, có ngày vào chuyền
   kế hoạch **gần nhất**, lệch tối đa **14 ngày**.
3. Tra `tb_plan` theo **chính các KHT của lượt đó** (bỏ dòng đã xoá mềm):
   - Người phụ trách là người được gán nhiều KHT nhất trong lượt.
   - Lượt là **mã lặp lại** nếu có KHT bị đánh dấu.
   - Không KHT nào được phân công → **không đưa vào báo cáo**.

### Vì sao không ghép thẳng với `tb_plan`

`tb_plan` chỉ chứa lượt "MoiTao" (trang Phân công chỉ hiện kế hoạch chưa chạy
xong). Ví dụ:

- Chuyền 25 chuyển sang **BM077LP ngày 04/11**. Lượt đó gồm KHT 137040–137044,
  nay đã chạy xong (ChoNhapKho), nên không có trên trang Phân công.
- Lượt BM077LP kế hoạch **13/11** (KHT 137046/137048) chỉ là may tiếp mã đang
  chạy, không phải lần chuyển đổi mới.

Nếu ghép thẳng theo "cùng chuyền, cùng mã" thì người phụ trách lượt 13/11 sẽ bị
gắn nhầm vào lần chuyển đổi 04/11. Vì vậy lượt 13/11 dù đã phân công cũng
**không bao giờ** lên báo cáo.

### Ngày kế hoạch không đáng tin

Hi-Garment hay dời ngày kế hoạch của KHT chưa xong. Ví dụ BK083MP chuyền 28
thực tế may từ 04/11, nhưng KHT 134594 ghi vào chuyền 13/11. Vì vậy **ngày trên
dashboard luôn là ngày thực tế từ Hiline**; ngày kế hoạch chỉ dùng để tìm lượt.

---

## Bước 4: Tính các chỉ số

| Chỉ số | Cách tính | Chuyền 3 |
|---|---|---|
| **HSBQ 3N** | Trung bình các ngày đã có số (làm tròn) | (3+17+48)/3 = **23%** |
| **Ramp-up** | **Y** nếu HSBQ 3N ≥ 70%, **N** nếu thấp hơn. Chưa đủ 3 ngày thì hiện **…** và chưa tính vào tỷ lệ | **N** |
| **Mục tiêu ngày** | Cố định 60% / 70% / 80% | |
| **Màu** | Xanh khi đạt mục tiêu; vàng khi ≥ 75% mục tiêu; đỏ khi thấp hơn | 3% < 45% → đỏ |
| **Xếp loại nhóm** | Đạt (≥ 70%) · Gần đạt (≥ 52,5%) · Cần cải thiện | |

Các khối còn lại đều tính từ cùng danh sách lượt này:

- **Dải KPI:** trung bình các lượt đang hiển thị. "Tỷ lệ đạt ramp-up 4/10"
  nghĩa là có 10 lượt đã đủ 3 ngày, trong đó 4 lượt đạt.
- **Bảng phân tích theo nhóm** và **thanh so sánh tỷ lệ đạt ramp-up:** gom theo
  người phụ trách. Bấm vào một nhóm để lọc toàn trang.
- **Biểu đồ cột theo chuyền & mã hàng:** HSBQ 3N của từng lượt (lượt chưa có số
  thì không vẽ).
- **Biểu đồ HSBQ 6 tháng:** HSBQ trung bình theo tháng của ngày chuyển đổi, mỗi
  người phụ trách một đường, cộng đường toàn công ty. Tháng không có lượt nào
  thì đường bị ngắt, không vẽ thành 0%. Mốc 6 tháng tính tới tháng cuối kỳ.

---

## Phân công và kỳ báo cáo là hai việc độc lập

- **Trang Phân công** lấy mọi KHT `isGoc = 0` có `TinhTrang = 'MoiTao'` từ
  Hi-Garment, **không lọc theo ngày** (giống màn PRODUCTION SCHEDULE). Danh sách
  có cả kế hoạch xa trong tương lai lẫn kế hoạch cũ chưa đóng.
- **Phân công gắn theo từng KHT** (`tb_plan.kht_id`), không có khoảng ngày. Gán
  xong là cố định cho KHT đó, dù Hi-Garment có dời ngày kế hoạch. Các KHT cùng
  lượt có cùng `run_kht_id` (KHTId dòng đầu lượt).
- **Báo cáo** mới lọc theo ngày, và lọc theo **ngày chuyển đổi thực tế** trên
  Hiline. Một lượt chỉ hiện trong kỳ khi đủ 3 điều kiện:
  1. Hiline ghi nhận lần chuyển đổi thực tế trong kỳ.
  2. Lần chuyển đổi ghép được với một lượt Hi-Garment (bước 3).
  3. Các KHT của chính lượt đó đã được phân công.

---

## Điểm cần biết

- **Không dùng "Tỉ lệ" của Hiline nữa.** Hiline tính cả ngày cho một mã, trong
  khi ngày chuyển đổi chuyền may cả hai mã. Tỉ lệ Hiline chỉ còn hiện trong
  tooltip để đối chiếu.
- **Điều kiện B1 lọc bớt lần đổi mã.** Tháng 10–11/2026 có 68 lần đổi mã, B1 bỏ
  13 lần (mã cũ còn nhiều hơn số may hôm trước, ví dụ chuyền 25 đổi BM078LP →
  AU870MP ngày 13/10 khi BM078LP còn 1102).
- **Nhập kho trễ làm số lệch ngày.** Ngày chưa quét thì 0%, ngày quét bù dồn
  cả hàng của ngày trước nên có thể cao hơn thực tế.
- **Phụ thuộc vào báo cáo Hiline và khai báo định mức.** Thiếu số thì ô hiện "—".
- **Quy tắc 10 ngày.** Nếu một mã quay lại chuyền sau ít hơn 10 ngày làm việc,
  lần quay lại đó không được tính là chuyển đổi mới.
- **Lượt đã chạy xong mà chưa từng được phân công** (vì không còn "MoiTao") sẽ
  không lên báo cáo. Ngoài ra, các tháng trước khi có trang Phân công gần như
  không có lượt nào trên dashboard.

## Các ngưỡng (hằng số đầu file `dashboard.service.js`)

| Hằng số | Giá trị | Ý nghĩa |
|---|---|---|
| `DAY_TARGETS` | 60 / 70 / 80 | Mục tiêu hiệu suất ngày 1/2/3 (%) |
| `HSBQ_TARGET` | 70 | Ngưỡng ramp-up đạt (%) |
| `NEW_WINDOW` | 10 | Số ngày làm việc không thấy mã thì tính là mã mới vào (kèm B1) |
| `HISTORY_DAYS` | 40 | Số ngày đọc lùi trước kỳ |
| `FOLLOW_DAYS` | 14 | Số ngày đọc tới sau kỳ |
| `DAY3_WITHIN` | 10 | Tìm ngày 1–3 trong ngần này ngày làm việc |
| `MATCH_PLAN_DAYS` | 14 | Lệch tối đa giữa ngày kế hoạch và ngày thực tế khi ghép lượt |
| `TREND_MONTHS` | 6 | Số tháng của biểu đồ xu hướng |
| `MAX_RANGE_DAYS` | 366 | Kỳ báo cáo dài tối đa |
