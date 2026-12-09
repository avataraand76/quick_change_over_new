-- =============================================================================
-- DÒ SỐ QUÉT CODE LẦN 2 (c2) CỦA HÀNG MITSU - dashboard QCO
-- Chạy trên MySQL 192.168.24.193 (database report_mitsu). Chỉ ĐỌC.
--
-- Hàng MITSU (khách hàng của đơn hàng trong eGMF có TenNgan chứa "MITSU"):
--   hiệu suất ngày 1, 2, 3 = c2 của mã mới trong ngày / Đ  (KHÔNG lấy nhập kho)
-- Đ lấy ở bảng cuối của file dashboard-kiem-tra.sql (chạy bên SQL Server).
-- Ngày 1-3 là 3 ngày làm việc đầu chuyền may mã mới theo báo cáo Hiline.
--
-- Kiểm tra mã có phải MITSU không: chạy bên SQL Server
--   SELECT RTRIM(dh.MaHang), kh.TenNgan
--   FROM eGMF.dbo.OMM_DonHang dh WITH (NOLOCK)
--   JOIN eGMF.dbo.Lib_KhachHang kh WITH (NOLOCK) ON kh.KHId = dh.KHId
--   WHERE dh.MaHang = '327N029B';
-- =============================================================================

SET @line    = 16;            -- số chuyền
SET @product = '327N029B';    -- mã MỚI (mã Hi-Garment)
SET @n1      = '2026-11-05';  -- ngày chuyển đổi

-- -----------------------------------------------------------------------------
-- 1. c2 theo ngày, theo mã trên chuyền quanh ngày chuyển đổi.
--    Ngày n1 thường có cả mã cũ lẫn mã mới -> chỉ lấy dòng mã mới.
--    Dòng mã mới của 3 ngày làm việc đầu tiên là n của ngày 1, 2, 3.
-- -----------------------------------------------------------------------------
SELECT t.*,
       CASE WHEN t.ngay = @n1 AND t.ma_hang = @product COLLATE utf8mb4_unicode_ci
            THEN 'n ngày 1' ELSE '' END AS ghi_chu
FROM (
  SELECT DATE(kl.ngay)              AS ngay,
         pd.machuyen,
         TRIM(mhp.mahang_higament)  AS ma_hang,
         SUM(kl.nhanslkiem)         AS c2_trong_ngay
  FROM report_mitsu.Kiem_Lan_2 kl
  JOIN report_mitsu.MaHang_PO mhp ON kl.id_mahang_po = mhp.id_mahang_po
  JOIN report_mitsu.PO_Dep pd     ON kl.id_po_dep    = pd.id_po_dep
  WHERE pd.machuyen = @line
    AND kl.ngay >= DATE_SUB(@n1, INTERVAL 3 DAY)
    AND kl.ngay <  DATE_ADD(@n1, INTERVAL 8 DAY)
  GROUP BY DATE(kl.ngay), pd.machuyen, TRIM(mhp.mahang_higament)
) t
ORDER BY t.ngay, t.ma_hang;

-- -----------------------------------------------------------------------------
-- 2. c2 của mã mới theo từng ngày từ n1 (3 dòng đầu = n ngày 1, 2, 3).
--    Ngày không có dòng -> n = 0 (không lấy tạm số may ra).
-- -----------------------------------------------------------------------------
SELECT DATE(kl.ngay) AS ngay, @line AS chuyen, @product AS ma_hang,
       SUM(kl.nhanslkiem) AS n_c2
FROM report_mitsu.Kiem_Lan_2 kl
JOIN report_mitsu.MaHang_PO mhp ON kl.id_mahang_po = mhp.id_mahang_po
JOIN report_mitsu.PO_Dep pd     ON kl.id_po_dep    = pd.id_po_dep
WHERE pd.machuyen = @line
  AND TRIM(mhp.mahang_higament) = @product COLLATE utf8mb4_unicode_ci
  AND kl.ngay >= @n1 AND kl.ngay < DATE_ADD(@n1, INTERVAL 14 DAY)
GROUP BY DATE(kl.ngay)
ORDER BY ngay
LIMIT 3;
