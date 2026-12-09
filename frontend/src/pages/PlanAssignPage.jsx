// frontend/src/pages/PlanAssignPage.jsx
//
// PHÂN CÔNG NGƯỜI PHỤ TRÁCH MÃ HÀNG (chỉ admin).
//
// Danh sách lấy trực tiếp từ HiGMF: mọi kế hoạch còn "MoiTao", nhóm theo
// CHUYỀN giống màn PRODUCTION SCHEDULE của Hi-Garment. Trong mỗi chuyền, mỗi
// dòng là một mã hàng (đơn vị phân công), bấm mũi tên để xem từng PO.
// Người được chọn phải là người đã được cấp quyền vào QCO.
//
// ── HIỆU NĂNG ──────────────────────────────────────────────────────────────
// Bảng có ~300 dòng mã hàng. Để thao tác không bị giật:
//   1. Mỗi dòng là component `memo` (PlanRow / LineHeader) và mọi callback
//      truyền xuống đều ổn định (useCallback) -> tick một ô chỉ vẽ lại đúng
//      dòng đó thay vì cả bảng.
//   2. KHÔNG đặt một MUI <Select> trong mỗi dòng (mỗi cái ~30 node DOM + vài
//      component). Dòng chỉ có một nút nhẹ; bấm vào thì mở MỘT <Menu> dùng
//      chung cho cả trang.
//   3. Ô tick là <input type="checkbox"> gốc, style dồn lên `tableSx` bằng
//      class - không có `sx` riêng trong từng ô (mỗi `sx` là một lần emotion
//      tính style khi render).
//   4. Từ khoá tìm kiếm đi qua useDeferredValue: ô nhập phản hồi ngay, bảng
//      lọc lại sau.

import {
  Fragment,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AssignmentInd,
  Box,
  Button,
  Chip,
  ChevronRight,
  CircularProgress,
  dash,
  dashSx,
  Menu,
  MenuItem,
  Refresh,
  Search,
  Select,
  Snackbar,
  Stack,
  Table,
  TableBody,
  TableContainer,
  TableHead,
  TextField,
  Typography,
  radii,
} from "../ui";
import MainLayout from "../components/MainLayout";
import DashPanel from "./dashboard/DashPanel";
import { api } from "../api/api";

/** "2026-11-04" -> "04/11" */
const shortDate = (iso) =>
  iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "-";
const fmtQty = (n) => Number(n || 0).toLocaleString("vi-VN");
const padLine = (line) => String(line).padStart(2, "0");

// Bộ lọc người phụ trách: "all" | "none" | <id nhân viên>
const FILTER_ALL = "all";
const FILTER_NONE = "none";
const FILTER_REPEAT = "repeat";
const COLS = 9;

const menuProps = {
  PaperProps: {
    sx: {
      bgcolor: dash.menu,
      color: dash.ink,
      border: `1px solid ${dash.border}`,
      "& .MuiMenuItem-root": { fontSize: "0.85rem" },
      "& .MuiMenuItem-root.Mui-selected": {
        bgcolor: "rgba(59, 130, 246, 0.22)",
      },
    },
  },
};

const selectSx = {
  minWidth: 190,
  fontSize: "0.85rem",
  color: dash.ink,
  borderRadius: `${radii.sm}px`,
  bgcolor: "rgba(255, 255, 255, 0.04)",
  "& .MuiOutlinedInput-notchedOutline": { borderColor: dash.border },
  "&:hover .MuiOutlinedInput-notchedOutline": {
    borderColor: dash.borderStrong,
  },
  "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
    borderColor: dash.status.blue,
  },
  "& .MuiSvgIcon-root": { color: dash.inkMuted },
  "& .MuiSelect-select": { py: 0.75 },
};

// Toàn bộ style của bảng ở MỘT chỗ - các ô chỉ gắn className.
const tableSx = {
  borderCollapse: "separate",
  "& th": {
    position: "sticky",
    top: 0,
    zIndex: 2,
    bgcolor: dash.rowHead,
    color: dash.inkSoft,
    fontWeight: 700,
    fontSize: "0.75rem",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    borderBottom: `1px solid ${dash.border}`,
    whiteSpace: "nowrap",
    textAlign: "left",
    px: 1.5,
    py: 1,
  },
  "& td": {
    color: dash.inkSoft,
    fontSize: "0.85rem",
    borderBottom: `1px solid ${dash.grid}`,
    whiteSpace: "nowrap",
    px: 1.5,
    py: 0.5,
    height: 40,
  },
  "& .num": { fontVariantNumeric: "tabular-nums" },
  "& .right": { textAlign: "right" },
  "& .check": { width: 40, pr: 0, textAlign: "center" },
  "& input[type=checkbox]": {
    width: 16,
    height: 16,
    cursor: "pointer",
    accentColor: dash.status.blue,
    verticalAlign: "middle",
  },

  // Dòng mã hàng
  "& tr.row:hover td": { bgcolor: "rgba(255, 255, 255, 0.04)" },
  "& tr.row.sel td": { bgcolor: "rgba(59, 130, 246, 0.12)" },
  "& .prod": { color: dash.ink, fontWeight: 700 },
  "& .muted": { color: dash.inkMuted, fontSize: "0.75rem", ml: 0.75 },
  "& .icon-btn": {
    display: "inline-flex",
    p: 0.25,
    mr: 0.25,
    border: 0,
    borderRadius: "50%",
    bgcolor: "transparent",
    color: dash.inkMuted,
    cursor: "pointer",
    verticalAlign: "middle",
    "&:hover": { bgcolor: "rgba(255, 255, 255, 0.08)" },
  },
  "& .chev": { fontSize: 20, transition: "transform 0.15s" },
  "& .chev.open": { transform: "rotate(90deg)" },

  // Nút chọn người phụ trách (thay cho MUI Select trong từng dòng)
  "& .owner-btn": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 1,
    minWidth: 190,
    px: 1.5,
    py: 0.75,
    font: "inherit",
    fontSize: "0.85rem",
    color: dash.ink,
    textAlign: "left",
    bgcolor: "rgba(255, 255, 255, 0.04)",
    border: `1px solid ${dash.border}`,
    borderRadius: `${radii.sm}px`,
    cursor: "pointer",
    "&:hover": { borderColor: dash.borderStrong },
    "&:focus-visible": {
      outline: `2px solid ${dash.status.blue}`,
      outlineOffset: 1,
    },
    "&:disabled": { opacity: 0.6, cursor: "progress" },
    "&::after": { content: '"▾"', color: dash.inkMuted, fontSize: "0.75rem" },
  },
  "& .owner-btn.empty": {
    color: dash.status.warn,
    borderStyle: "dashed",
    borderColor: "rgba(245, 158, 11, 0.4)",
  },
  "& .revoked": { color: dash.status.bad, fontWeight: 700, ml: 1 },
  "& .partial": {
    color: dash.status.warn,
    fontSize: "0.75rem",
    fontWeight: 700,
    ml: 1,
  },
  // Nút đánh dấu mã lặp lại
  "& .repeat-btn": {
    minWidth: 84,
    px: 1.25,
    py: 0.5,
    font: "inherit",
    fontSize: "0.75rem",
    fontWeight: 700,
    color: dash.inkMuted,
    bgcolor: "transparent",
    border: `1px solid ${dash.border}`,
    borderRadius: `${radii.sm}px`,
    cursor: "pointer",
    "&:hover": { borderColor: dash.borderStrong, color: dash.inkSoft },
    "&:focus-visible": {
      outline: `2px solid ${dash.status.blue}`,
      outlineOffset: 1,
    },
    "&:disabled": { opacity: 0.6, cursor: "progress" },
  },
  "& .repeat-btn.on": {
    color: dash.ink,
    bgcolor: "rgba(168, 85, 247, 0.28)",
    borderColor: "rgba(168, 85, 247, 0.7)",
    "&:hover": { bgcolor: "rgba(168, 85, 247, 0.38)" },
  },

  // Dòng tiêu đề chuyền
  "& tr.line-head td": {
    bgcolor: "rgba(59, 130, 246, 0.08)",
    borderBottom: `1px solid ${dash.border}`,
    cursor: "pointer",
  },
  "& .line-title": {
    color: dash.ink,
    fontWeight: 800,
    ml: 0.5,
    mr: 1.5,
  },
  "& .line-info": { color: dash.inkMuted, fontSize: "0.75rem", mr: 1.5 },
  "& .warn": { color: dash.status.warn, fontSize: "0.75rem", fontWeight: 700 },
  "& .good": { color: dash.status.good, fontSize: "0.75rem", fontWeight: 700 },

  // Dòng PO mở rộng
  "& tr.po td": {
    fontSize: "0.8rem",
    color: dash.inkMuted,
    bgcolor: "rgba(0, 0, 0, 0.18)",
    height: 32,
    py: 0.25,
  },
  "& tr.po .po-no": { color: dash.inkSoft, fontWeight: 700 },

  "& td.empty-state": {
    textAlign: "center",
    color: dash.inkMuted,
    py: 6,
    height: "auto",
  },
};

const ownerLabel = (o) => (o.ma_nv ? `${o.ten_nv} · ${o.ma_nv}` : o.ten_nv);

const toPayloadItem = (p) => ({
  line: p.line,
  product: p.product,
  line_in_date: p.line_in_date,
  // Phân công lưu theo từng dòng kế hoạch HiGMF của lượt này
  kht_ids: p.pos.map((po) => po.kht_id),
});

/** Gọi API, không đụng state - trả { items, error } để component tự áp. */
const requestPlans = async () => {
  try {
    const res = await api.plans.list();
    return { items: res.data?.items || [], error: "" };
  } catch (error) {
    return {
      items: [],
      error:
        error.response?.data?.message || "Không tải được kế hoạch từ HiGMF",
    };
  }
};

/** Ô tick gốc của trình duyệt, hỗ trợ trạng thái "chọn một phần". */
const NativeCheck = ({ checked, indeterminate = false, onChange, label }) => {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
    />
  );
};

// ── Dòng tiêu đề chuyền ─────────────────────────────────────────────────────
const LineHeader = memo(function LineHeader({
  group,
  collapsed,
  selState,
  onToggleLine,
  onSelectRows,
}) {
  return (
    <tr className="line-head" onClick={() => onToggleLine(group.line)}>
      <td className="check">
        <NativeCheck
          checked={selState === "all"}
          indeterminate={selState === "some"}
          onChange={() => onSelectRows(group.rows, selState !== "all")}
          label={`Chọn tất cả mã của chuyền ${group.line}`}
        />
      </td>
      <td colSpan={COLS - 1}>
        <ChevronRight
          className={collapsed ? "chev" : "chev open"}
          sx={{ verticalAlign: "middle", color: dash.inkMuted }}
        />
        <span className="line-title">CHUYỀN: {padLine(group.line)}</span>
        <span className="line-info">
          {group.rows.length} lượt · SL {fmtQty(group.quantity)}
        </span>
        {group.unassigned > 0 ? (
          <span className="warn">{group.unassigned} chưa phân công</span>
        ) : (
          <span className="good">Đã phân công đủ</span>
        )}
      </td>
    </tr>
  );
});

// ── Dòng mã hàng (+ các dòng PO khi mở) ─────────────────────────────────────
const PlanRow = memo(function PlanRow({
  p,
  ownerName,
  revoked,
  isSelected,
  isSaving,
  isOpen,
  onToggleSelect,
  onToggleOpen,
  onOpenOwnerMenu,
  onToggleRepeat,
}) {
  return (
    <>
      <tr className={isSelected ? "row sel" : "row"}>
        <td className="check">
          <NativeCheck
            checked={isSelected}
            onChange={() => onToggleSelect(p.key)}
            label={`Chọn ${p.product} chuyền ${p.line}`}
          />
        </td>
        <td>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onToggleOpen(p.key)}
            aria-label={`${isOpen ? "Ẩn" : "Xem"} ${p.pos.length} PO của ${p.product}`}
            aria-expanded={isOpen}
          >
            <ChevronRight className={isOpen ? "chev open" : "chev"} />
          </button>
          <span className="prod">{p.product}</span>
          <span className="muted">{p.pos.length} PO</span>
        </td>
        <td>
          <button
            type="button"
            className={ownerName ? "owner-btn" : "owner-btn empty"}
            disabled={isSaving}
            onClick={(e) => onOpenOwnerMenu(e.currentTarget, p)}
            aria-haspopup="menu"
            aria-label={`Người phụ trách ${p.product} chuyền ${p.line}: ${ownerName || "chưa phân công"}`}
          >
            {isSaving ? "Đang lưu..." : ownerName || "Chưa phân công"}
          </button>
          {revoked && !isSaving && (
            <span
              className="revoked"
              title="Người này đã bị thu hồi quyền vào hệ thống - nên phân công lại"
            >
              !
            </span>
          )}
          {ownerName && !isSaving && p.owner_po < p.pos.length && (
            <span
              className="partial"
              title="Có PO mới thêm vào lượt này sau khi phân công - chọn lại người phụ trách để gán đủ"
            >
              {p.owner_po}/{p.pos.length} PO
            </span>
          )}
        </td>
        <td>
          <button
            type="button"
            className={p.is_repeat ? "repeat-btn on" : "repeat-btn"}
            disabled={isSaving}
            onClick={() => onToggleRepeat(p)}
            aria-pressed={p.is_repeat}
            aria-label={`${p.product} chuyền ${p.line} là mã hàng lặp lại`}
            title={
              p.is_repeat
                ? "Đang đánh dấu là mã lặp lại - bấm để bỏ"
                : "Bấm để đánh dấu là mã hàng lặp lại"
            }
          >
            {p.is_repeat ? "Lặp lại" : "Mã mới"}
          </button>
        </td>
        <td>{p.customer}</td>
        <td>{p.category}</td>
        <td className="num right">{fmtQty(p.quantity)}</td>
        <td className="num">
          {shortDate(p.line_in_date)}
          {p.last_line_in_date !== p.line_in_date && (
            <span className="muted">→ {shortDate(p.last_line_in_date)}</span>
          )}
        </td>
        <td />
      </tr>

      {isOpen &&
        p.pos.map((po) => (
          <tr key={po.kht_id} className="po">
            <td />
            <td style={{ paddingLeft: 48 }}>
              {po.buy_month} · PO <span className="po-no">{po.po_no}</span>
            </td>
            <td />
            <td />
            <td />
            <td>{po.category}</td>
            <td className="num right">{fmtQty(po.quantity)}</td>
            <td className="num">{shortDate(po.line_in_date)}</td>
            <td className="num right">
              {po.capacity ? fmtQty(po.capacity) : ""}
            </td>
          </tr>
        ))}
    </>
  );
});

const toggleKey = (prev, key) => {
  const next = new Set(prev);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};

const PlanAssignPage = () => {
  const [lineFilter, setLineFilter] = useState("");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [ownerFilter, setOwnerFilter] = useState(FILTER_ALL);

  const [items, setItems] = useState([]);
  const [owners, setOwners] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [selected, setSelected] = useState(() => new Set());
  const [bulkOwner, setBulkOwner] = useState("");
  const [savingKeys, setSavingKeys] = useState(() => new Set());

  // Chuyền đang THU GỌN (mặc định mở hết) và mã hàng đang MỞ xem PO
  const [collapsedLines, setCollapsedLines] = useState(() => new Set());
  const [openProducts, setOpenProducts] = useState(() => new Set());

  // Menu chọn người phụ trách dùng chung: { anchor, item }
  const [ownerMenu, setOwnerMenu] = useState(null);

  const [notification, setNotification] = useState({
    open: false,
    severity: "success",
    message: "",
  });
  const notify = useCallback(
    (severity, message) => setNotification({ open: true, severity, message }),
    []
  );

  // ── Tải dữ liệu ─────────────────────────────────────────────────────────
  const applyPlans = useCallback(({ items: next, error }) => {
    setItems(next);
    setSelected(new Set());
    setLoadError(error);
    setLoading(false);
  }, []);

  const reload = () => {
    setLoading(true);
    setLoadError("");
    requestPlans().then(applyPlans);
  };

  useEffect(() => {
    api.plans
      .owners()
      .then((res) => res.success && setOwners(res.data || []))
      .catch(() => notify("error", "Không tải được danh sách người phụ trách"));
  }, [notify]);

  useEffect(() => {
    requestPlans().then(applyPlans);
  }, [applyPlans]);

  // ── Lọc phía client ─────────────────────────────────────────────────────
  const ownerMap = useMemo(
    () => new Map(owners.map((o) => [o.id, o])),
    [owners]
  );

  const allLines = useMemo(
    () => [...new Set(items.map((p) => p.line))],
    [items]
  );

  const searched = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return items.filter((p) => {
      if (lineFilter && p.line !== lineFilter) return false;
      if (!q) return true;
      return (
        p.product.toLowerCase().includes(q) ||
        p.customer?.toLowerCase().includes(q) ||
        p.category?.toLowerCase().includes(q) ||
        p.pos.some((po) => po.buy_month?.toLowerCase().includes(q))
      );
    });
  }, [items, deferredQuery, lineFilter]);

  // Đếm theo người phụ trách (trên tập đã lọc theo chuyền + từ khoá)
  const workload = useMemo(() => {
    const counts = new Map();
    let unassigned = 0;
    let repeat = 0;
    for (const p of searched) {
      if (p.owner) counts.set(p.owner.id, (counts.get(p.owner.id) || 0) + 1);
      else unassigned += 1;
      if (p.is_repeat) repeat += 1;
    }
    return { counts, unassigned, repeat };
  }, [searched]);

  const visible = useMemo(() => {
    if (ownerFilter === FILTER_ALL) return searched;
    if (ownerFilter === FILTER_NONE) return searched.filter((p) => !p.owner);
    if (ownerFilter === FILTER_REPEAT) {
      return searched.filter((p) => p.is_repeat);
    }
    return searched.filter((p) => p.owner?.id === ownerFilter);
  }, [searched, ownerFilter]);

  // Nhóm theo chuyền (items đã được backend sắp theo chuyền -> ngày vào chuyền)
  const lineGroups = useMemo(() => {
    const map = new Map();
    for (const p of visible) {
      if (!map.has(p.line)) map.set(p.line, []);
      map.get(p.line).push(p);
    }
    return [...map.entries()].map(([line, rows]) => ({
      line,
      rows,
      unassigned: rows.filter((p) => !p.owner).length,
      quantity: rows.reduce((s, p) => s + p.quantity, 0),
    }));
  }, [visible]);

  const ownerChips = useMemo(() => {
    const ids = new Set([
      ...owners.map((o) => o.id),
      ...workload.counts.keys(),
    ]);
    return [...ids]
      .map((id) => {
        const o = ownerMap.get(id) ||
          searched.find((p) => p.owner?.id === id)?.owner || {
            id,
            ten_nv: `#${id}`,
          };
        return { ...o, count: workload.counts.get(id) || 0 };
      })
      .sort((a, b) => b.count - a.count || a.ten_nv.localeCompare(b.ten_nv));
  }, [owners, ownerMap, workload, searched]);

  // ── Callback ổn định cho các dòng memo ──────────────────────────────────
  const toggleSelect = useCallback(
    (key) => setSelected((prev) => toggleKey(prev, key)),
    []
  );
  const toggleOpen = useCallback(
    (key) => setOpenProducts((prev) => toggleKey(prev, key)),
    []
  );
  const toggleLine = useCallback(
    (line) => setCollapsedLines((prev) => toggleKey(prev, line)),
    []
  );
  const selectRows = useCallback(
    (rows, on) =>
      setSelected((prev) => {
        const next = new Set(prev);
        rows.forEach((p) => (on ? next.add(p.key) : next.delete(p.key)));
        return next;
      }),
    []
  );
  const openOwnerMenu = useCallback(
    (anchor, item) => setOwnerMenu({ anchor, item }),
    []
  );

  const allCollapsed =
    lineGroups.length > 0 &&
    lineGroups.every((g) => collapsedLines.has(g.line));
  const toggleAllLines = () =>
    setCollapsedLines(
      allCollapsed ? new Set() : new Set(lineGroups.map((g) => g.line))
    );

  const allVisibleSelected =
    visible.length > 0 && visible.every((p) => selected.has(p.key));
  const someVisibleSelected = visible.some((p) => selected.has(p.key));

  // ── Lưu (phân công / đánh dấu lặp lại) ──────────────────────────────────
  /**
   * Gọi API cho các lượt `targets`; thành công thì áp `patch(p)` lên từng
   * lượt trong state thay vì tải lại cả danh sách.
   */
  const persist = async (targets, request, patch, failMessage) => {
    const keys = targets.map((p) => p.key);
    setSavingKeys((prev) => new Set([...prev, ...keys]));
    try {
      const res = await request(targets.map(toPayloadItem));
      if (res.success) {
        const keySet = new Set(keys);
        setItems((prev) =>
          prev.map((p) => (keySet.has(p.key) ? { ...p, ...patch(p) } : p))
        );
        notify("success", res.message);
        return true;
      }
    } catch (error) {
      notify("error", error.response?.data?.message || failMessage);
    } finally {
      setSavingKeys((prev) => {
        const next = new Set(prev);
        keys.forEach((k) => next.delete(k));
        return next;
      });
    }
    return false;
  };

  const saveOwner = (targets, ownerId) => {
    const o = ownerId ? ownerMap.get(ownerId) : null;
    const owner = o
      ? { id: o.id, ma_nv: o.ma_nv, ten_nv: o.ten_nv, has_access: true }
      : null;
    return persist(
      targets,
      (payload) => api.plans.assignOwner(payload, ownerId),
      (p) => ({ owner, owner_po: owner ? p.pos.length : 0 }),
      "Không lưu được phân công"
    );
  };

  const saveRepeat = (targets, isRepeat) =>
    persist(
      targets,
      (payload) => api.plans.setRepeat(payload, isRepeat),
      () => ({ is_repeat: isRepeat }),
      "Không lưu được đánh dấu mã lặp lại"
    );

  // Callback ổn định cho PlanRow (memo) nhưng luôn gọi bản saveRepeat mới nhất
  const saveRepeatRef = useRef(saveRepeat);
  useEffect(() => {
    saveRepeatRef.current = saveRepeat;
  });
  const toggleRepeat = useCallback(
    (p) => saveRepeatRef.current([p], !p.is_repeat),
    []
  );

  const handlePickOwner = (ownerId) => {
    const target = ownerMenu?.item;
    setOwnerMenu(null);
    if (!target || (target.owner?.id ?? null) === ownerId) return;
    saveOwner([target], ownerId);
  };

  const selectedItems = useMemo(
    () => items.filter((p) => selected.has(p.key)),
    [items, selected]
  );

  const handleBulkRepeat = async (isRepeat) => {
    if (selectedItems.length === 0) return;
    if (await saveRepeat(selectedItems, isRepeat)) setSelected(new Set());
  };

  const handleBulkAssign = async (ownerId) => {
    if (selectedItems.length === 0) return;
    const okSaved = await saveOwner(selectedItems, ownerId);
    if (okSaved) {
      setSelected(new Set());
      setBulkOwner("");
    }
  };

  const assignedCount = useMemo(
    () => items.filter((p) => p.owner).length,
    [items]
  );

  // ── Giao diện ───────────────────────────────────────────────────────────
  const filterChip = (key, label, count, active) => (
    <Chip
      key={key}
      label={`${label} (${count})`}
      size="small"
      onClick={() => setOwnerFilter(key)}
      sx={{
        fontWeight: 700,
        fontSize: "0.75rem",
        color: active ? dash.ink : dash.inkSoft,
        bgcolor: active
          ? "rgba(59, 130, 246, 0.28)"
          : "rgba(255, 255, 255, 0.05)",
        border: `1px solid ${active ? dash.status.blue : dash.border}`,
        "&:hover": { bgcolor: "rgba(59, 130, 246, 0.18)" },
      }}
    />
  );

  const renderLineGroup = (g) => {
    const collapsed = collapsedLines.has(g.line);
    let selCount = 0;
    for (const p of g.rows) if (selected.has(p.key)) selCount += 1;
    const selState =
      selCount === 0 ? "none" : selCount === g.rows.length ? "all" : "some";

    return (
      <Fragment key={`line-${g.line}`}>
        <LineHeader
          group={g}
          collapsed={collapsed}
          selState={selState}
          onToggleLine={toggleLine}
          onSelectRows={selectRows}
        />
        {!collapsed &&
          g.rows.map((p) => {
            const known = p.owner ? ownerMap.get(p.owner.id) : null;
            return (
              <PlanRow
                key={p.key}
                p={p}
                ownerName={p.owner ? known?.ten_nv || p.owner.ten_nv : null}
                revoked={Boolean(p.owner && !known)}
                isSelected={selected.has(p.key)}
                isSaving={savingKeys.has(p.key)}
                isOpen={openProducts.has(p.key)}
                onToggleSelect={toggleSelect}
                onToggleOpen={toggleOpen}
                onOpenOwnerMenu={openOwnerMenu}
                onToggleRepeat={toggleRepeat}
              />
            );
          })}
      </Fragment>
    );
  };

  const menuItem = ownerMenu?.item;
  const menuRevoked = menuItem?.owner && !ownerMap.has(menuItem.owner.id);

  return (
    <MainLayout
      title="Phân Công Mã Hàng"
      subtitle="Gán người chịu trách nhiệm cho từng mã hàng trên từng chuyền theo kế hoạch HiGMF"
    >
      <Stack spacing={2}>
        {/* ── BỘ LỌC ──────────────────────────────────────────────────── */}
        <DashPanel
          title="Kế hoạch mới tạo"
          icon={
            <AssignmentInd sx={{ fontSize: 18, color: dash.status.blue }} />
          }
          action={
            <Typography sx={{ color: dash.inkMuted, fontSize: "0.75rem" }}>
              {allLines.length} chuyền · {items.length} lượt · {assignedCount}{" "}
              đã phân công ·{" "}
              <Box
                component="span"
                sx={{ color: dash.status.warn, fontWeight: 700 }}
              >
                {items.length - assignedCount} chưa
              </Box>
            </Typography>
          }
        >
          <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={1.5}
            useFlexGap
            flexWrap="wrap"
            alignItems={{ xs: "stretch", sm: "center" }}
            sx={{ p: 1.5 }}
          >
            <Select
              size="small"
              displayEmpty
              value={lineFilter}
              onChange={(e) => setLineFilter(e.target.value)}
              MenuProps={menuProps}
              inputProps={{ "aria-label": "Lọc theo chuyền" }}
              renderValue={(v) =>
                v ? `Chuyền ${padLine(v)}` : "Tất cả chuyền"
              }
              sx={{ ...selectSx, minWidth: 160 }}
            >
              <MenuItem value="">Tất cả chuyền</MenuItem>
              {allLines.map((l) => (
                <MenuItem key={l} value={l}>
                  Chuyền {padLine(l)}
                </MenuItem>
              ))}
            </Select>
            <TextField
              size="small"
              placeholder="Lọc mã hàng, khách hàng, buy..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              InputProps={{
                startAdornment: (
                  <Search sx={{ color: dash.inkMuted, fontSize: 18, mr: 1 }} />
                ),
              }}
              inputProps={{ "aria-label": "Lọc mã hàng, khách hàng hoặc buy" }}
              sx={{ ...dashSx.darkInput, minWidth: { sm: 260 } }}
            />

            <Box sx={{ flex: 1 }} />

            <Button
              onClick={toggleAllLines}
              disabled={lineGroups.length === 0}
              sx={{ color: dash.inkSoft, height: 40, whiteSpace: "nowrap" }}
            >
              {allCollapsed ? "Mở tất cả chuyền" : "Thu gọn tất cả chuyền"}
            </Button>
            <Button
              variant="contained"
              onClick={reload}
              disabled={loading}
              startIcon={
                loading ? (
                  <CircularProgress size={16} color="inherit" />
                ) : (
                  <Refresh />
                )
              }
              sx={{
                ...dashSx.primaryButton,
                height: 40,
                px: 2.5,
                whiteSpace: "nowrap",
              }}
            >
              Tải lại
            </Button>
          </Stack>

          {/* Lọc theo người phụ trách + khối lượng từng người */}
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            flexWrap="wrap"
            sx={{ px: 1.5, pb: 1.5 }}
          >
            {filterChip(
              FILTER_ALL,
              "Tất cả",
              searched.length,
              ownerFilter === FILTER_ALL
            )}
            {filterChip(
              FILTER_NONE,
              "Chưa phân công",
              workload.unassigned,
              ownerFilter === FILTER_NONE
            )}
            {filterChip(
              FILTER_REPEAT,
              "Mã lặp lại",
              workload.repeat,
              ownerFilter === FILTER_REPEAT
            )}
            {ownerChips.map((o) =>
              filterChip(o.id, o.ten_nv, o.count, ownerFilter === o.id)
            )}
          </Stack>
        </DashPanel>

        {/* ── THANH PHÂN CÔNG HÀNG LOẠT ─────────────────────────────────── */}
        {selectedItems.length > 0 && (
          <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={1.5}
            alignItems={{ xs: "stretch", sm: "center" }}
            useFlexGap
            flexWrap="wrap"
            sx={{
              p: 1.5,
              borderRadius: `${radii.md}px`,
              "& .MuiButton-root": { whiteSpace: "nowrap", px: 2 },
              bgcolor: "rgba(59, 130, 246, 0.14)",
              border: `1px solid ${dash.borderStrong}`,
            }}
          >
            <Typography
              sx={{
                color: dash.ink,
                fontWeight: 700,
                fontSize: "0.9rem",
                whiteSpace: "nowrap",
              }}
            >
              Đã chọn {selectedItems.length} lượt chuyển đổi
            </Typography>
            <Select
              size="small"
              displayEmpty
              value={bulkOwner}
              onChange={(e) => setBulkOwner(e.target.value)}
              MenuProps={menuProps}
              sx={{ ...selectSx, minWidth: 240 }}
              inputProps={{
                "aria-label": "Chọn người phụ trách cho các mã đã chọn",
              }}
            >
              <MenuItem value="" disabled>
                Chọn người phụ trách...
              </MenuItem>
              {owners.map((o) => (
                <MenuItem key={o.id} value={o.id}>
                  {ownerLabel(o)}
                </MenuItem>
              ))}
            </Select>
            <Button
              variant="contained"
              disabled={!bulkOwner || savingKeys.size > 0}
              onClick={() => handleBulkAssign(bulkOwner)}
              sx={{ ...dashSx.primaryButton, height: 38 }}
            >
              Phân công
            </Button>
            <Button
              variant="outlined"
              disabled={savingKeys.size > 0}
              onClick={() => handleBulkAssign(null)}
              sx={{
                height: 38,
                color: dash.status.bad,
                borderColor: "rgba(239, 68, 68, 0.45)",
                borderRadius: `${radii.sm}px`,
                "&:hover": {
                  borderColor: dash.status.bad,
                  bgcolor: "rgba(239, 68, 68, 0.12)",
                },
              }}
            >
              Gỡ phân công
            </Button>
            <Button
              variant="outlined"
              disabled={savingKeys.size > 0}
              onClick={() => handleBulkRepeat(true)}
              sx={{
                height: 38,
                color: dash.ink,
                borderColor: "rgba(168, 85, 247, 0.6)",
                borderRadius: `${radii.sm}px`,
                "&:hover": {
                  borderColor: "rgba(168, 85, 247, 0.9)",
                  bgcolor: "rgba(168, 85, 247, 0.16)",
                },
              }}
            >
              Đánh dấu lặp lại
            </Button>
            <Button
              disabled={savingKeys.size > 0}
              onClick={() => handleBulkRepeat(false)}
              sx={{ color: dash.inkSoft, height: 38 }}
            >
              Bỏ lặp lại
            </Button>
            <Button
              onClick={() => setSelected(new Set())}
              sx={{ color: dash.inkMuted, height: 38 }}
            >
              Bỏ chọn
            </Button>
          </Stack>
        )}

        {/* ── BẢNG KẾ HOẠCH THEO CHUYỀN ──────────────────────────────────── */}
        <DashPanel noPadding>
          {loadError ? (
            <Alert severity="error" sx={{ m: 2 }}>
              {loadError}
            </Alert>
          ) : (
            <TableContainer
              sx={{ maxHeight: "calc(100dvh - 300px)", minHeight: 240 }}
            >
              <Table
                size="small"
                aria-label="Kế hoạch theo chuyền và người phụ trách"
                sx={tableSx}
              >
                <TableHead>
                  <tr>
                    <th className="check">
                      <NativeCheck
                        checked={allVisibleSelected}
                        indeterminate={
                          someVisibleSelected && !allVisibleSelected
                        }
                        onChange={() =>
                          selectRows(visible, !allVisibleSelected)
                        }
                        label="Chọn tất cả mã đang hiển thị"
                      />
                    </th>
                    <th>Mã hàng</th>
                    <th>Người phụ trách</th>
                    <th>Mã lặp lại</th>
                    <th>Khách hàng</th>
                    <th>Chủng loại</th>
                    <th className="right">Số lượng</th>
                    <th>
                      Ngày vào chuyền <br />
                      dự kiến
                    </th>
                    <th className="right">Định mức</th>
                  </tr>
                </TableHead>
                <TableBody>
                  {loading && items.length === 0 ? (
                    <tr>
                      <td colSpan={COLS} className="empty-state">
                        <CircularProgress
                          size={28}
                          sx={{ color: dash.status.blue }}
                        />
                      </td>
                    </tr>
                  ) : lineGroups.length === 0 ? (
                    <tr>
                      <td colSpan={COLS} className="empty-state">
                        {items.length === 0
                          ? "Không có kế hoạch nào đang ở trạng thái Mới tạo"
                          : "Không có mã hàng nào khớp bộ lọc"}
                      </td>
                    </tr>
                  ) : (
                    lineGroups.map(renderLineGroup)
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </DashPanel>

        {owners.length === 0 && !loading && (
          <Alert severity="info">
            Chưa có ai được cấp quyền vào hệ thống. Vào Trang Admin để cấp quyền
            trước, rồi mới phân công được.
          </Alert>
        )}
      </Stack>

      {/* Menu chọn người phụ trách - MỘT cái cho cả bảng */}
      <Menu
        anchorEl={ownerMenu?.anchor || null}
        open={Boolean(ownerMenu)}
        onClose={() => setOwnerMenu(null)}
        {...menuProps}
      >
        <MenuItem
          selected={!menuItem?.owner}
          onClick={() => handlePickOwner(null)}
        >
          <em>Chưa phân công</em>
        </MenuItem>
        {owners.map((o) => (
          <MenuItem
            key={o.id}
            selected={menuItem?.owner?.id === o.id}
            onClick={() => handlePickOwner(o.id)}
          >
            {ownerLabel(o)}
          </MenuItem>
        ))}
        {menuRevoked && (
          <MenuItem selected disabled>
            {menuItem.owner.ten_nv} (đã thu hồi quyền)
          </MenuItem>
        )}
      </Menu>

      <Snackbar
        open={notification.open}
        autoHideDuration={3500}
        onClose={(e, reason) =>
          reason !== "clickaway" &&
          setNotification((prev) => ({ ...prev, open: false }))
        }
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      >
        <Alert
          severity={notification.severity}
          variant="filled"
          onClose={() => setNotification((prev) => ({ ...prev, open: false }))}
        >
          {notification.message}
        </Alert>
      </Snackbar>
    </MainLayout>
  );
};

export default PlanAssignPage;
