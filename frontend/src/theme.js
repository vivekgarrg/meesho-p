import { createTheme } from "@mui/material/styles";
import { C, FONT, SHADOW, R, cssVars } from "./ui/tokens";

/*
 * MUI wears the same clothes: every value here comes from ui/tokens.js. MUI is
 * kept for what it does well underneath (dialogs that hold the focus, the data
 * grid, tooltips); anything visible should come from ui/.
 */
const pair = (main, dark, light) => ({ main, dark, light, contrastText: "#fff" });
const cellBorder = `1px solid ${C.line}`;
const head = { background: C.subtle, color: C.muted, fontSize: 12, fontWeight: 500, lineHeight: 1.4 };

const theme = createTheme({
  palette: {
    primary: pair(C.brand, C.brandStrong, C.brandLine),
    secondary: pair(C.ink2, C.ink, C.muted),
    success: pair(C.good, "#075C38", C.goodLine),
    error: pair(C.bad, "#A3182F", C.badLine),
    warning: pair(C.warn, "#7A4800", C.warnLine),
    info: pair(C.info, "#174A9F", C.infoLine),
    background: { default: C.canvas, paper: C.surface },
    text: { primary: C.ink, secondary: C.muted, disabled: C.faint },
    divider: C.line,
    action: { hover: C.sunken, selected: C.brandSoft },
  },
  typography: {
    fontFamily: FONT, fontSize: 13, fontWeightRegular: 400, fontWeightMedium: 500, fontWeightBold: 600,
    h1: { fontSize: 22, fontWeight: 700, letterSpacing: "-0.015em" },
    h2: { fontSize: 20, fontWeight: 600, letterSpacing: "-0.01em" },
    h3: { fontSize: 20, fontWeight: 600, letterSpacing: "-0.01em" },
    h4: { fontSize: 20, fontWeight: 600 },
    h5: { fontSize: 20, fontWeight: 600 },
    h6: { fontSize: 15, fontWeight: 600 },
    subtitle1: { fontSize: 14, fontWeight: 500 },
    subtitle2: { fontSize: 13, fontWeight: 600 },
    body1: { fontSize: 14 },
    body2: { fontSize: 13 },
    caption: { fontSize: 12, color: C.muted },
    overline: { fontSize: 12, fontWeight: 500, letterSpacing: 0, textTransform: "none", lineHeight: 1.5 },
    button: { fontWeight: 600, textTransform: "none", letterSpacing: 0 },
  },
  // Above the full-screen scanning desks (3000) and the phone menu (3600).
  zIndex: { modal: 4500, snackbar: 4600, tooltip: 4700 },
  shape: { borderRadius: R.md },
  shadows: ["none", ...Array(7).fill("none"), ...Array(17).fill(SHADOW.pop)],
  components: {
    MuiCssBaseline: { styleOverrides: { ":root": cssVars } },
    MuiButtonBase: { defaultProps: { disableRipple: true } },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { height: 36, padding: "0 14px", borderRadius: R.md, fontSize: 13, boxShadow: "none", whiteSpace: "nowrap" },
        sizeSmall: { height: 30, padding: "0 10px", fontSize: 12 },
        sizeLarge: { height: 44, padding: "0 20px", fontSize: 14 },
        outlined: { background: C.surface, borderColor: C.lineStrong, color: C.ink2, "&:hover": { background: C.sunken, borderColor: C.lineStrong } },
        text: { "&:hover": { background: C.sunken } },
      },
    },
    MuiIconButton: { styleOverrides: { root: { borderRadius: R.md, color: C.muted, "&:hover": { background: C.sunken, color: C.ink } }, sizeSmall: { padding: 6 } } },
    MuiTextField: { defaultProps: { size: "small", variant: "outlined" } },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: R.md, fontSize: 13, background: C.surface,
          "&:hover .MuiOutlinedInput-notchedOutline": { borderColor: C.faint },
          "&.Mui-focused .MuiOutlinedInput-notchedOutline": { borderWidth: 1, borderColor: C.brand, boxShadow: `0 0 0 3px ${C.brandSoft}` },
        },
        notchedOutline: { borderColor: C.lineStrong },
        input: { "&::placeholder": { color: C.faint, opacity: 1 } },
      },
    },
    MuiInputLabel: { styleOverrides: { root: { fontSize: 13 } } },
    MuiMenuItem: { styleOverrides: { root: { fontSize: 13, borderRadius: R.sm, margin: "0 5px" } } },
    MuiCard: { defaultProps: { elevation: 0 }, styleOverrides: { root: { borderRadius: R.lg, border: cellBorder, boxShadow: "none" } } },
    MuiPaper: { defaultProps: { elevation: 0 }, styleOverrides: { rounded: { borderRadius: R.lg }, outlined: { borderColor: C.line } } },
    MuiPopover: { styleOverrides: { paper: { border: cellBorder, boxShadow: SHADOW.pop } } },
    MuiMenu: { styleOverrides: { paper: { border: cellBorder, boxShadow: SHADOW.pop } } },
    MuiChip: {
      styleOverrides: {
        root: { height: 24, borderRadius: R.sm, fontWeight: 500, fontSize: 12, background: C.sunken, color: C.ink2 },
        sizeSmall: { height: 21 },
        label: { paddingLeft: 7, paddingRight: 7 },
        clickable: { borderRadius: 99, "&:hover": { background: C.line } },
        outlined: { background: C.surface, borderColor: C.lineStrong },
        colorPrimary: { background: C.brandSoft, color: C.brand, "& .MuiChip-deleteIcon": { color: C.brand } },
        colorSuccess: { background: C.goodSoft, color: C.good },
        colorError: { background: C.badSoft, color: C.bad },
        colorWarning: { background: C.warnSoft, color: C.warn },
        colorInfo: { background: C.infoSoft, color: C.info },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderBottom: cellBorder, fontSize: 13, padding: "10px 12px", color: C.ink2, "&:first-of-type": { paddingLeft: 18 }, "&:last-of-type": { paddingRight: 18 } },
        head: { ...head, whiteSpace: "nowrap", padding: "9px 12px" },
      },
    },
    MuiTableRow: { styleOverrides: { root: { "tbody > &:hover": { background: C.subtle }, "tbody > &:last-of-type > .MuiTableCell-root": { borderBottom: 0 } } } },
    MuiDataGrid: {
      styleOverrides: {
        root: {
          "--DataGrid-containerBackground": C.subtle, "--DataGrid-rowBorderColor": C.line, "--unstable_DataGrid-radius": `${R.lg}px`,
          border: 0, borderRadius: 0, fontFamily: FONT, fontSize: 13, color: C.ink2, fontVariantNumeric: "tabular-nums",
          "& .MuiDataGrid-cell:focus, & .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-cell:focus-within, & .MuiDataGrid-columnHeader:focus-within": { outline: "none" },
          "& .MuiDataGrid-columnSeparator": { display: "none" },
          // A cell holding more than plain text: centred, on its own line height.
          "& .MuiDataGrid-cell:has(> *)": { display: "flex", alignItems: "center", lineHeight: 1.4 },
          "& .MuiDataGrid-cell--textRight:has(> *)": { justifyContent: "flex-end" },
        },
        columnHeader: { ...head, padding: "0 12px", "&:first-of-type": { paddingLeft: 18 } },
        columnHeaderTitle: { fontWeight: 500 },
        row: { "&:hover": { background: C.subtle }, "&.Mui-selected, &.Mui-selected:hover": { background: C.brandSoft } },
        cell: { borderColor: C.line, padding: "0 12px", "&:first-of-type": { paddingLeft: 18 } },
        footerContainer: { borderTop: cellBorder, minHeight: 48 },
      },
    },
    MuiTablePagination: { styleOverrides: { root: { color: C.muted }, selectLabel: { fontSize: 13 }, displayedRows: { fontSize: 13 } } },
    MuiDialog: { styleOverrides: { paper: { borderRadius: 14, boxShadow: SHADOW.modal, margin: 24, ".ui-modal--sheet&": { margin: 0, borderRadius: "14px 14px 0 0", maxHeight: "92dvh" } } } },
    MuiBackdrop: { styleOverrides: { root: { "&:not(.MuiBackdrop-invisible)": { backgroundColor: "rgba(25,27,34,.42)" } } } },
    MuiDialogTitle: { styleOverrides: { root: { fontWeight: 600, fontSize: 16, padding: "18px 24px 10px" } } },
    MuiDialogActions: { styleOverrides: { root: { padding: "14px 24px", borderTop: cellBorder } } },
    MuiLinearProgress: { styleOverrides: { root: { borderRadius: 99, height: 6, background: C.sunken }, bar: { borderRadius: 99 } } },
    MuiCircularProgress: { defaultProps: { size: 24, thickness: 4 } },
    MuiAlert: { styleOverrides: { root: { borderRadius: R.md, fontSize: 13, padding: "4px 14px" } } },
    MuiTooltip: { styleOverrides: { tooltip: { fontSize: 12, borderRadius: R.sm, fontWeight: 500, background: C.ink, padding: "5px 9px" } } },
    MuiTab: { defaultProps: { disableRipple: true }, styleOverrides: { root: { textTransform: "none", fontWeight: 500, fontSize: 14, minHeight: 40, minWidth: 0, padding: "9px 2px", marginRight: 22, color: C.muted, "&.Mui-selected": { color: C.brand, fontWeight: 600 } } } },
    MuiTabs: { styleOverrides: { root: { minHeight: 40, borderBottom: cellBorder }, indicator: { height: 2, background: C.brand } } },
    MuiToggleButton: { defaultProps: { disableRipple: true }, styleOverrides: { root: { height: 32, padding: "0 12px", border: 0, borderRadius: `${R.sm}px !important`, fontSize: 13, fontWeight: 500, textTransform: "none", color: C.muted, "&.Mui-selected, &.Mui-selected:hover": { background: C.surface, color: C.ink, fontWeight: 600, boxShadow: `0 0 0 1px ${C.line}` } } } },
    MuiToggleButtonGroup: { styleOverrides: { root: { background: C.sunken, padding: 2, gap: 2, borderRadius: R.md } } },
    MuiCheckbox: { styleOverrides: { root: { padding: 6, color: C.faint } } },
    MuiSwitch: { defaultProps: { size: "small" } },
    MuiAccordion: { styleOverrides: { root: { border: cellBorder, borderRadius: R.lg, "&::before": { display: "none" } } } },
  },
});

export default theme;
