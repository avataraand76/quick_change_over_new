// frontend/src/pages/dashboard/PeriodPicker.jsx
//
// Chọn kỳ báo cáo cho dashboard: các kỳ hay dùng bấm một lần, hoặc tự nhập
// từ ngày - đến ngày. Dùng ô date gốc của trình duyệt, không kéo thêm thư viện.

import { useState } from "react";
import {
  Box,
  Button,
  ButtonBase,
  CalendarMonth,
  Popover,
  Stack,
  Typography,
  dash,
} from "../../ui";

const iso = (d) => {
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};
const toVn = (s) => (s ? s.split("-").reverse().join("/") : "");

/** Các kỳ chọn nhanh, tính theo ngày hôm nay */
const presets = () => {
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth();
  const daysAgo = (n) => iso(new Date(y, m, today.getDate() - n));
  return [
    { label: "Tháng này", from: iso(new Date(y, m, 1)), to: iso(today) },
    {
      label: "Tháng trước",
      from: iso(new Date(y, m - 1, 1)),
      to: iso(new Date(y, m, 0)),
    },
    { label: "7 ngày qua", from: daysAgo(6), to: iso(today) },
    { label: "30 ngày qua", from: daysAgo(29), to: iso(today) },
    {
      label: "Quý này",
      from: iso(new Date(y, Math.floor(m / 3) * 3, 1)),
      to: iso(today),
    },
  ];
};

const inputSx = {
  colorScheme: "dark",
  width: "100%",
  boxSizing: "border-box",
  px: 1,
  py: 0.6,
  fontSize: "0.85rem",
  fontFamily: "inherit",
  color: dash.ink,
  background: dash.tile,
  border: `1px solid ${dash.border}`,
  borderRadius: "6px",
  outline: "none",
  "&:focus": { borderColor: dash.status.blue },
};

/**
 * @param {{ from: string, to: string }} value  YYYY-MM-DD (kỳ đang xem)
 * @param {(range: {from: string, to: string}) => void} onChange
 */
const PeriodPicker = ({ value, onChange }) => {
  const [anchor, setAnchor] = useState(null);
  const [draft, setDraft] = useState(value);

  const open = (e) => {
    setDraft(value);
    setAnchor(e.currentTarget);
  };
  const apply = (range) => {
    onChange(range);
    setAnchor(null);
  };

  const today = iso(new Date());
  const invalid = !draft.from || !draft.to || draft.from > draft.to;

  return (
    <>
      <ButtonBase
        onClick={open}
        aria-haspopup="dialog"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          px: 1.25,
          py: 0.4,
          background: dash.tile,
          border: `1px solid ${anchor ? dash.status.blue : dash.border}`,
          borderRadius: "8px",
          "&:hover": { borderColor: dash.borderStrong },
        }}
      >
        <CalendarMonth sx={{ color: dash.status.blue, fontSize: 16 }} />
        <Typography
          sx={{ color: dash.inkSoft, fontSize: "0.75rem", fontWeight: 700 }}
        >
          {value.from
            ? `${toVn(value.from)} – ${toVn(value.to)}`
            : "Đang tải..."}
        </Typography>
      </ButtonBase>

      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          paper: {
            sx: {
              mt: 0.75,
              p: 1.5,
              width: 300,
              background: dash.rowHead,
              border: `1px solid ${dash.borderStrong}`,
              borderRadius: "10px",
              color: dash.ink,
            },
          },
        }}
      >
        <Typography
          sx={{ fontSize: "0.75rem", fontWeight: 700, color: dash.inkSoft }}
        >
          CHỌN NHANH
        </Typography>
        <Stack direction="row" flexWrap="wrap" sx={{ gap: 0.6, mt: 0.75 }}>
          {presets().map((p) => {
            const active = p.from === value.from && p.to === value.to;
            return (
              <Button
                key={p.label}
                size="small"
                onClick={() => apply({ from: p.from, to: p.to })}
                sx={{
                  minWidth: 0,
                  px: 1,
                  py: 0.25,
                  fontSize: "0.75rem",
                  textTransform: "none",
                  fontWeight: active ? 700 : 500,
                  color: active ? "#ffffff" : dash.inkSoft,
                  background: active ? dash.gradients.primary : dash.tile,
                  border: `1px solid ${dash.border}`,
                  borderRadius: "6px",
                  "&:hover": {
                    color: "#ffffff",
                    borderColor: dash.borderStrong,
                  },
                }}
              >
                {p.label}
              </Button>
            );
          })}
        </Stack>

        <Typography
          sx={{
            fontSize: "0.75rem",
            fontWeight: 700,
            color: dash.inkSoft,
            mt: 1.5,
          }}
        >
          TUỲ CHỌN
        </Typography>
        <Stack direction="row" spacing={1} sx={{ mt: 0.75 }}>
          <Box sx={{ flex: 1 }}>
            <Typography
              component="label"
              htmlFor="period-from"
              sx={{ fontSize: "0.72rem", color: dash.inkMuted }}
            >
              Từ ngày
            </Typography>
            <Box
              component="input"
              id="period-from"
              type="date"
              value={draft.from}
              max={draft.to || today}
              onChange={(e) =>
                setDraft((d) => ({ ...d, from: e.target.value }))
              }
              sx={inputSx}
            />
          </Box>
          <Box sx={{ flex: 1 }}>
            <Typography
              component="label"
              htmlFor="period-to"
              sx={{ fontSize: "0.72rem", color: dash.inkMuted }}
            >
              Đến ngày
            </Typography>
            <Box
              component="input"
              id="period-to"
              type="date"
              value={draft.to}
              min={draft.from}
              max={today}
              onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
              sx={inputSx}
            />
          </Box>
        </Stack>
        <Stack
          direction="row"
          justifyContent="flex-end"
          sx={{ mt: 1.25, gap: 1 }}
        >
          <Button
            size="small"
            onClick={() => setAnchor(null)}
            sx={{ textTransform: "none", color: dash.inkSoft }}
          >
            Huỷ
          </Button>
          <Button
            size="small"
            variant="contained"
            disabled={invalid}
            onClick={() => apply(draft)}
            sx={{ textTransform: "none", fontWeight: 700 }}
          >
            Áp dụng
          </Button>
        </Stack>
      </Popover>
    </>
  );
};

export default PeriodPicker;
