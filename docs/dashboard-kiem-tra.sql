-- =============================================================================
-- DÒ SỐ CÔNG THỨC HIỆU SUẤT 3 NGÀY SAU CHUYỂN ĐỔI (dashboard QCO)
-- Chạy trên SQL Server có HiPro + eGMF + IT_VLH. Chỉ ĐỌC (WITH NOLOCK).
--
-- Đổi 3 biến bên dưới rồi chạy cả file (hoặc từng phần). Mỗi phần trả một bảng:
--   1. Báo cáo Hiline quanh ngày chuyển đổi (kế hoạch, luỹ kế, định mức, may, tỉ lệ)
--   2. SAM, T: bản chốt theo ngày (IT_VLH) và khai báo hiện tại (HiPro)
--   3. Nhập kho theo ngày của mã mới
--   4. Tính trọn công thức: a, b, t-, Đ, n, hiệu suất ngày 1-3 (giống backend)
--
-- Công thức:
--   B1: n1 khi a < b. a = kế hoạch - luỹ kế (mã cũ), b = may trong ngày, cả
--       hai lấy ở ngày làm việc trước n1.
--   B2: ngày 1: Đ = (T - t-) / SAM, t- = a / b * T  (a <= 0 thì t- = 0)
--       T lấy bản CHỐT NGÀY n1 trong IT_VLH..NV_SoDoChuyen_DinhMuc_History
--       (GioLamViec = T). Không có bản chốt (trước 29/10/2026) mới lấy T khai
--       báo hiện tại trong HiPro - bản này bị ghi đè mỗi ngày.
--       SAM lấy khai báo HIỆN TẠI trong HiPro (không có mới lấy SAM bản chốt).
--       ngày 2, 3: Đ = định mức trong ngày của báo cáo Hiline (STT 16)
--   B3: hiệu suất = nhập kho trong ngày (n) / Đ
--       HÀNG MITSU, CẢ 3 NGÀY: n = số quét code lần 2 (c2), KHÔNG lấy nhập kho.
--       c2 nằm ở MySQL report_mitsu -> chạy file dashboard-kiem-tra-mitsu.sql.
--       Bảng 0 bên dưới cho biết mã có phải MITSU không.
--       chưa có số quét -> n = 0 (KHÔNG lấy tạm số may ra)
-- =============================================================================

DECLARE @line    int         = 25;          -- số chuyền
DECLARE @product varchar(50) = 'BM077LP';   -- mã MỚI
DECLARE @n1      date        = '2026-11-04'; -- ngày chuyển đổi cần dò

-- -----------------------------------------------------------------------------
-- 0. Khách hàng của mã mới. TenNgan có "MITSU" -> ngày 1-3 dùng c2 (file MySQL).
-- -----------------------------------------------------------------------------
SELECT DISTINCT RTRIM(dh.MaHang) AS ma_hang, kh.TenNgan AS khach_hang,
       CASE WHEN kh.TenNgan LIKE '%MITSU%'
            THEN N'MITSU: ngày 1-3 lấy quét code lần 2' ELSE N'lấy nhập kho' END AS nguon_n
FROM eGMF.dbo.OMM_DonHang dh WITH (NOLOCK)
JOIN eGMF.dbo.Lib_KhachHang kh WITH (NOLOCK) ON kh.KHId = dh.KHId
WHERE RTRIM(dh.MaHang) = @product;

-- -----------------------------------------------------------------------------
-- Đọc báo cáo Hiline của chuyền vào bảng tạm (cột chuyền là động: line25 ...)
-- -----------------------------------------------------------------------------
IF OBJECT_ID('tempdb..#bc') IS NOT NULL DROP TABLE #bc;
CREATE TABLE #bc (
  ngay date, ma_hang varchar(50), ke_hoach float, luy_ke float,
  dinh_muc_ngay float, may_trong_ngay float, ti_le_hiline float
);

DECLARE @col sysname = QUOTENAME('line' + CAST(@line AS varchar(10)));
DECLARE @q nvarchar(max) = N'
SELECT CAST(Ngay AS date),
       LTRIM(RTRIM(MAX(CASE WHEN STT = 1
            THEN LEFT(' + @col + ', CHARINDEX(''##'', ' + @col + ' + ''##'') - 1) END))),
       MAX(CASE WHEN STT = 2  THEN TRY_CAST(' + @col + ' AS float) END),
       MAX(CASE WHEN STT = 3  THEN TRY_CAST(' + @col + ' AS float) END),
       MAX(CASE WHEN STT = 16 THEN TRY_CAST(' + @col + ' AS float) END),
       MAX(CASE WHEN STT = 17 THEN TRY_CAST(' + @col + ' AS float) END),
       MAX(CASE WHEN STT = 20 THEN TRY_CAST(REPLACE(' + @col + ', ''%'', '''') AS float) END)
FROM HiPro.dbo.BaoCao_NangSuat_Ngay WITH (NOLOCK)
WHERE Ngay >= DATEADD(day, -15, @n1) AND Ngay < DATEADD(day, 15, @n1)
  AND STT IN (1, 2, 3, 16, 17, 20)
GROUP BY CAST(Ngay AS date)';
INSERT INTO #bc EXEC sp_executesql @q, N'@n1 date', @n1;

-- -----------------------------------------------------------------------------
-- 1. Báo cáo Hiline quanh ngày chuyển đổi
--    con_lai = kế hoạch - luỹ kế (a của NGÀY HÔM SAU)
--    b1_cho_ngay_sau = 'a < b' nghĩa là ngày làm việc kế tiếp thoả B1
-- -----------------------------------------------------------------------------
SELECT ngay, ma_hang, ke_hoach, luy_ke,
       ke_hoach - luy_ke AS con_lai,
       dinh_muc_ngay, may_trong_ngay, ti_le_hiline,
       CASE WHEN ke_hoach - luy_ke < may_trong_ngay
            THEN 'a < b' ELSE '' END AS b1_cho_ngay_sau
FROM #bc
WHERE ngay BETWEEN DATEADD(day, -7, @n1) AND DATEADD(day, 10, @n1)
ORDER BY ngay;

-- -----------------------------------------------------------------------------
-- 2a. Bản chốt khai báo định mức THEO NGÀY của chuyền (IT_VLH).
--     Hiline chụp mỗi sáng cho ngày hôm trước. GioLamViec = T của ngày đó,
--     DinhMuc = T / SAM = định mức trong ngày (STT 16) của báo cáo.
--     Dòng ngày n1 (cột la_ngay_n1 = 'n1') cho T của ngày 1.
-- -----------------------------------------------------------------------------
SELECT ngay, TenChuyen, MaHang, SAM, GioLamViec AS T, DinhMuc,
       ROUND(GioLamViec * 1.0 / NULLIF(SAM, 0), 1) AS T_chia_SAM,
       LaoDongHienDien, created_at,
       CASE WHEN ngay = @n1 THEN 'n1' ELSE '' END AS la_ngay_n1
FROM IT_VLH.dbo.NV_SoDoChuyen_DinhMuc_History WITH (NOLOCK)
WHERE RTRIM(TenChuyen) = CAST(@line AS varchar(10))
  AND ngay BETWEEN DATEADD(day, -3, @n1) AND DATEADD(day, 10, @n1)
ORDER BY ngay, id;

-- -----------------------------------------------------------------------------
-- 2b. Khai báo định mức HIỆN TẠI (HiPro): SAM của ngày 1; T chỉ dùng khi
--     không có bản chốt.
--     Cột SoLaoDong thực chất là T. Bảng chỉ giữ bản mới nhất, T đổi mỗi ngày.
-- -----------------------------------------------------------------------------
SELECT TOP 1 Id, TenChuyen, MaHang, SAM, SoLaoDong AS T, DinhMuc,
       ROUND(SoLaoDong * 1.0 / SAM, 1) AS T_chia_SAM
FROM HiPro.dbo.NV_SoDoChuyen_KhaiBaoDinhMuc WITH (NOLOCK)
WHERE RTRIM(TenChuyen) = CAST(@line AS varchar(10))
  AND RTRIM(MaHang) = @product
  AND SAM > 0 AND SoLaoDong > 0
ORDER BY Id DESC;

-- -----------------------------------------------------------------------------
-- 3. Nhập kho theo ngày của mã mới trên chuyền.
--    Nhật ký ghi LUỸ KẾ theo (đơn hàng, cụm PO) -> trong ngày = luỹ kế cuối
--    ngày - luỹ kế lần quét trước.
-- -----------------------------------------------------------------------------
IF OBJECT_ID('tempdb..#nk') IS NOT NULL DROP TABLE #nk;
WITH d AS (
  SELECT l.DHid, l.cumpo, CAST(l.NgayQuet AS date) AS ngay,
         MAX(l.SoLuongNhapKho) AS luy_ke
  FROM eGMF.dbo.Kiem_Tra_Nhap_Kho_Log l WITH (NOLOCK)
  JOIN eGMF.dbo.OMM_DonHang dh WITH (NOLOCK) ON dh.DHId = l.DHid
  JOIN HiPro.dbo.DM_Chuyen dmc WITH (NOLOCK) ON dmc.IdChuyenOMM = l.chuyen_id
  WHERE dmc.MaChuyen = @line
    AND RTRIM(dh.MaHang) = @product
    AND l.NgayQuet < DATEADD(day, 15, @n1)
  GROUP BY l.DHid, l.cumpo, CAST(l.NgayQuet AS date)
),
x AS (
  SELECT *, LAG(luy_ke) OVER (PARTITION BY DHid, cumpo ORDER BY ngay) AS truoc
  FROM d
)
SELECT ngay, DHid, cumpo, truoc AS luy_ke_truoc, luy_ke,
       CASE WHEN luy_ke > ISNULL(truoc, 0)
            THEN luy_ke - ISNULL(truoc, 0) ELSE 0 END AS nhap_kho_ngay
INTO #nk
FROM x
WHERE ngay >= DATEADD(day, -15, @n1);

SELECT * FROM #nk
WHERE ngay BETWEEN DATEADD(day, -3, @n1) AND DATEADD(day, 10, @n1)
ORDER BY ngay, cumpo;

-- -----------------------------------------------------------------------------
-- 4. Tính trọn công thức (cùng cách với backend)
-- -----------------------------------------------------------------------------
DECLARE @sam float, @T float, @nguon_T nvarchar(50),
        @sam_kb float, @T_kb float;
-- Khai báo hiện tại (HiPro): lấy SAM
SELECT TOP 1 @sam_kb = SAM, @T_kb = SoLaoDong
FROM HiPro.dbo.NV_SoDoChuyen_KhaiBaoDinhMuc WITH (NOLOCK)
WHERE RTRIM(TenChuyen) = CAST(@line AS varchar(10))
  AND RTRIM(MaHang) = @product AND SAM > 0 AND SoLaoDong > 0
ORDER BY Id DESC;
-- Bản chốt ngày n1 (IT_VLH, đúng chuyền, đúng mã mới): lấy T
SELECT TOP 1 @T = GioLamViec, @sam = SAM, @nguon_T = N'chốt ngày n1 (IT_VLH)'
FROM IT_VLH.dbo.NV_SoDoChuyen_DinhMuc_History WITH (NOLOCK)
WHERE RTRIM(TenChuyen) = CAST(@line AS varchar(10))
  AND RTRIM(MaHang) = @product AND ngay = @n1
  AND SAM > 0 AND GioLamViec > 0
ORDER BY id DESC;
-- Không có bản chốt -> T khai báo hiện tại
IF @T IS NULL
  SELECT @T = @T_kb, @nguon_T = N'khai báo hiện tại (HiPro)';
-- SAM: khai báo hiện tại; không có mới dùng SAM bản chốt
IF @sam_kb IS NOT NULL SET @sam = @sam_kb;

-- Ngày làm việc trước n1 (có may, có mã) -> a, b
DECLARE @ma_cu varchar(50), @a float, @b float;
SELECT TOP 1 @ma_cu = ma_hang, @a = ke_hoach - luy_ke, @b = may_trong_ngay
FROM #bc
WHERE ngay < @n1 AND may_trong_ngay > 0 AND ISNULL(ma_hang, '') <> ''
ORDER BY ngay DESC;

DECLARE @t_cu float =
  CASE WHEN @b > 0 AND @T IS NOT NULL
       THEN (CASE WHEN @a > 0 THEN @a ELSE 0 END) / @b * @T END;

SELECT @ma_cu AS ma_cu, @a AS a_con_lai, @b AS b_may_hom_truoc,
       CASE WHEN @a < @b THEN N'Thoả B1' ELSE N'KHÔNG thoả B1' END AS b1,
       @sam AS SAM, @T AS T, @nguon_T AS nguon_T, ROUND(@t_cu, 0) AS t_cu;

WITH ngay3 AS (
  SELECT TOP 3 ROW_NUMBER() OVER (ORDER BY ngay) AS ngay_thu, *
  FROM #bc
  WHERE ngay >= @n1 AND may_trong_ngay > 0 AND ma_hang = @product
  ORDER BY ngay
),
tinh AS (
  SELECT g.ngay_thu, g.ngay, g.luy_ke, g.may_trong_ngay, g.ti_le_hiline,
         g.dinh_muc_ngay,
         (SELECT SUM(nhap_kho_ngay) FROM #nk WHERE #nk.ngay = g.ngay) AS nhap_kho,
         CASE WHEN g.ngay_thu = 1 THEN (@T - @t_cu) / @sam ELSE g.dinh_muc_ngay END AS dm
  FROM ngay3 g
)
SELECT ngay_thu, ngay,
       nhap_kho, may_trong_ngay, luy_ke,
       ISNULL(nhap_kho, 0) AS n,
       CASE WHEN nhap_kho > 0 THEN N'nhập kho' ELSE N'không có -> 0' END AS nguon_n,
       ROUND(dm, 0) AS dinh_muc_D,
       ROUND(100.0 *
         ISNULL(nhap_kho, 0) / NULLIF(dm, 0), 0) AS hieu_suat_pct,
       ti_le_hiline
FROM tinh
ORDER BY ngay_thu;
