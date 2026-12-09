// frontend/src/pages/dashboard/dashboardData.js
//
// Cửa lấy dữ liệu duy nhất của dashboard: GET /api/dashboard/changeovers
// (lần chuyển đổi thực tế theo báo cáo năng suất Hiline + người phụ trách từ
// trang Phân công). Mọi bảng, KPI, biểu đồ đều tính từ đây; các component chỉ
// nhận props.

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../api/api";

/** Mục tiêu hiệu suất từng ngày sau chuyển đổi (%) */
export const dayTargets = { d1: 60, d2: 70, d3: 80 };

/** Ngưỡng đạt của HSBQ 3 ngày (%) - dùng cho đường mục tiêu trên biểu đồ */
export const hsbqTarget = 70;

const toVnDate = (iso) => (iso ? iso.split("-").reverse().join("/") : "");

const nowLabel = () => {
  const now = new Date();
  const d = new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(now);
  const t = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(now);
  return `${d} ${t}`;
};

/** Một dòng API -> dòng bảng (API chỉ trả lượt đã phân công). */
const toRow = (r) => ({
  stt: r.stt,
  key: `${r.line}|${r.product}|${r.date}`,
  group: r.group,
  to: r.line,
  maMoi: r.is_repeat ? null : r.product,
  maLap: r.is_repeat ? r.product : null,
  date: toVnDate(r.date),
  dayDates: r.days.map((d) => toVnDate(d.date)),
  // Chi tiết cách tính từng ngày: { date, rate, qty, target, source }
  dayInfo: r.days.map((d) => ({ ...d, date: toVnDate(d.date) })),
  calc: r.calc || null,
  d1: r.d1,
  d2: r.d2,
  d3: r.d3,
  hsbq3: r.hsbq3,
  // null = chưa đủ 3 ngày, chưa kết luận
  rampUp: r.ramp_up,
});

const avgOf = (vals) => {
  const v = vals.filter((x) => x != null);
  return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null;
};

/** Xếp loại theo HSBQ: đạt mục tiêu / trên 75% mục tiêu / thấp hơn. */
const ratingOf = (hsbq, target) => {
  if (hsbq == null) return { label: "Chưa có số", level: "none" };
  if (hsbq >= target) return { label: "Đạt", level: "good" };
  if (hsbq >= target * 0.75) return { label: "Gần đạt", level: "warn" };
  return { label: "Cần cải thiện", level: "bad" };
};

/** Một dòng tổng hợp (một nhóm hoặc toàn công ty). */
const summarize = (group, list, target) => {
  const k = computeKpi(list);
  return {
    group,
    count: list.length,
    hsbq3: k.hsbqCompany,
    rampUp: `${k.rampUpAchieved}/${k.rampUpTotal}`,
    rampUpPct: k.rampUpTotal
      ? Math.round((k.rampUpAchieved / k.rampUpTotal) * 100)
      : null,
    maMoi: k.hsbqMaMoi,
    maLap: k.hsbqMaLap,
    rating: ratingOf(k.hsbqCompany, target),
  };
};

/** "2026-11" -> "T11/26" */
const monthLabel = (ym) => `T${Number(ym.slice(5))}/${ym.slice(2, 4)}`;

/** KPI tính từ các dòng đang hiển thị (cả khi lọc theo nhóm). */
export function computeKpi(list) {
  const decided = list.filter((r) => r.rampUp != null);
  return {
    totalChangeovers: list.length,
    hsbqCompany: avgOf(list.map((r) => r.hsbq3)),
    hsbqByDay: {
      d1: avgOf(list.map((r) => r.d1)),
      d2: avgOf(list.map((r) => r.d2)),
      d3: avgOf(list.map((r) => r.d3)),
    },
    hsbqMaMoi: avgOf(list.filter((r) => r.maMoi).map((r) => r.hsbq3)),
    hsbqMaLap: avgOf(list.filter((r) => r.maLap).map((r) => r.hsbq3)),
    rampUpAchieved: decided.filter((r) => r.rampUp).length,
    rampUpTotal: decided.length,
  };
}

/**
 * Cửa duy nhất để trang lấy dữ liệu.
 *
 * @param {{from?: string, to?: string}} range YYYY-MM-DD; bỏ trống = đầu tháng -> hôm nay
 */
export const useDashboardData = ({ from, to } = {}) => {
  const [state, setState] = useState({
    loading: true,
    error: null,
    payload: null,
    updatedAt: "",
  });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true, error: null }));
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let alive = true;
    api.dashboard
      .changeovers({ from, to })
      .then((res) => {
        if (!alive) return;
        setState({
          loading: false,
          error: null,
          payload: res.data,
          updatedAt: nowLabel(),
        });
      })
      .catch((err) => {
        if (!alive) return;
        setState((s) => ({
          ...s,
          loading: false,
          error:
            err?.response?.data?.message || "Không tải được số liệu hiệu suất",
        }));
      });
    return () => {
      alive = false;
    };
  }, [from, to, tick]);

  return useMemo(() => {
    const p = state.payload;
    const realRows = p ? p.rows.map(toRow) : [];
    const target = p?.hsbq_target ?? hsbqTarget;
    const realGroups = [...new Set(realRows.map((r) => r.group))].sort((a, b) =>
      a.localeCompare(b, "vi"),
    );
    return {
      // Kỳ đang xem dạng YYYY-MM-DD (cho bộ chọn ngày)
      range: p ? p.period : { from: "", to: "" },
      period: {
        from: p ? toVnDate(p.period.from) : "",
        to: p ? toVnDate(p.period.to) : "",
        updatedAt: state.updatedAt,
      },
      dayTargets: p?.day_targets || dayTargets,
      hsbqTarget: target,
      groups: realGroups,
      rows: realRows,
      kpi: computeKpi(realRows),
      months: (p?.monthly.months || []).map(monthLabel),
      // Giữ thứ tự nhóm cố định (như bộ lọc) để màu mỗi đường không đổi
      monthlySeries: realGroups
        .map((g) => p?.monthly.series.find((x) => x.name === g))
        .filter(Boolean),
      companySeries: p
        ? { name: "TOÀN CÔNG TY", values: p.monthly.company }
        : null,
      groupSummary: realGroups.map((g) =>
        summarize(
          g,
          realRows.filter((r) => r.group === g),
          target,
        ),
      ),
      companySummary: summarize("TOÀN CÔNG TY", realRows, target),
      loading: state.loading,
      error: state.error,
      reload,
    };
  }, [state, reload]);
};
