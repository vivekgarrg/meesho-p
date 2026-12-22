import Fullscreen from "@mui/icons-material/FullscreenOutlined";
import FullscreenExit from "@mui/icons-material/FullscreenExitOutlined";
import FlashlightOn from "@mui/icons-material/FlashlightOnOutlined";
import Cameraswitch from "@mui/icons-material/CameraswitchOutlined";
import React from "react";
import Add from "@mui/icons-material/AddOutlined";
import Alert from "@mui/icons-material/WarningAmberOutlined";
import ArrowBack from "@mui/icons-material/ArrowBackOutlined";
import ArrowForward from "@mui/icons-material/ArrowForwardOutlined";
import Bank from "@mui/icons-material/AccountBalanceOutlined";
import Barcode from "@mui/icons-material/QrCode2Outlined";
import Beach from "@mui/icons-material/BeachAccessOutlined";
import Bell from "@mui/icons-material/NotificationsNoneOutlined";
import Block from "@mui/icons-material/BlockOutlined";
import Bolt from "@mui/icons-material/BoltOutlined";
import Business from "@mui/icons-material/StorefrontOutlined";
import Calendar from "@mui/icons-material/CalendarMonthOutlined";
import Camera from "@mui/icons-material/PhotoCameraOutlined";
import Campaign from "@mui/icons-material/CampaignOutlined";
import Cart from "@mui/icons-material/ShoppingBagOutlined";
import Chart from "@mui/icons-material/BarChartOutlined";
import Chat from "@mui/icons-material/ChatBubbleOutlineOutlined";
import Check from "@mui/icons-material/CheckOutlined";
import CheckCircle from "@mui/icons-material/CheckCircleOutlined";
import ChevronDown from "@mui/icons-material/KeyboardArrowDownOutlined";
import ChevronLeft from "@mui/icons-material/ChevronLeftOutlined";
import ChevronRight from "@mui/icons-material/ChevronRightOutlined";
import ChevronUp from "@mui/icons-material/KeyboardArrowUpOutlined";
import Clean from "@mui/icons-material/CleaningServicesOutlined";
import Clock from "@mui/icons-material/ScheduleOutlined";
import Close from "@mui/icons-material/CloseOutlined";
import Copy from "@mui/icons-material/ContentCopyOutlined";
import Crop from "@mui/icons-material/CropOutlined";
import Dashboard from "@mui/icons-material/SpaceDashboardOutlined";
import Doc from "@mui/icons-material/DescriptionOutlined";
import Download from "@mui/icons-material/FileDownloadOutlined";
import Edit from "@mui/icons-material/EditOutlined";
import ErrorIcon from "@mui/icons-material/ErrorOutlineOutlined";
import Extension from "@mui/icons-material/ExtensionOutlined";
import FileCheck from "@mui/icons-material/FactCheckOutlined";
import Filter from "@mui/icons-material/FilterListOutlined";
import Folder from "@mui/icons-material/FolderOutlined";
import Grid from "@mui/icons-material/GridViewOutlined";
import Group from "@mui/icons-material/GroupsOutlined";
import Hand from "@mui/icons-material/PanToolOutlined";
import Hash from "@mui/icons-material/TagOutlined";
import Help from "@mui/icons-material/HelpOutlineOutlined";
import History from "@mui/icons-material/HistoryOutlined";
import Hourglass from "@mui/icons-material/HourglassEmptyOutlined";
import ImageIcon from "@mui/icons-material/ImageOutlined";
import Inbox from "@mui/icons-material/MoveToInboxOutlined";
import Info from "@mui/icons-material/InfoOutlined";
import Inventory from "@mui/icons-material/Inventory2Outlined";
import Key from "@mui/icons-material/VpnKeyOutlined";
import Kanban from "@mui/icons-material/ViewKanbanOutlined";
import Layers from "@mui/icons-material/LayersOutlined";
import LinkIcon from "@mui/icons-material/LinkOutlined";
import ListIcon from "@mui/icons-material/FormatListBulletedOutlined";
import Lock from "@mui/icons-material/LockOutlined";
import Lookup from "@mui/icons-material/ManageSearchOutlined";
import Logout from "@mui/icons-material/LogoutOutlined";
import Mail from "@mui/icons-material/ForwardToInboxOutlined";
import MenuIcon from "@mui/icons-material/MenuOutlined";
import Minus from "@mui/icons-material/RemoveOutlined";
import More from "@mui/icons-material/MoreHorizOutlined";
import OpenNew from "@mui/icons-material/OpenInNewOutlined";
import Pause from "@mui/icons-material/PauseOutlined";
import Payments from "@mui/icons-material/PaymentsOutlined";
import Percent from "@mui/icons-material/PercentOutlined";
import Person from "@mui/icons-material/PersonOutlineOutlined";
import Phone from "@mui/icons-material/PhoneOutlined";
import Pin from "@mui/icons-material/LocationOnOutlined";
import Play from "@mui/icons-material/PlayArrowOutlined";
import Printer from "@mui/icons-material/LocalPrintshopOutlined";
import Receipt from "@mui/icons-material/ReceiptLongOutlined";
import Refresh from "@mui/icons-material/RefreshOutlined";
import Returns from "@mui/icons-material/AssignmentReturnOutlined";
import Rocket from "@mui/icons-material/RocketLaunchOutlined";
import Rupee from "@mui/icons-material/CurrencyRupeeOutlined";
import Save from "@mui/icons-material/SaveOutlined";
import Scan from "@mui/icons-material/QrCodeScannerOutlined";
import Search from "@mui/icons-material/SearchOutlined";
import Send from "@mui/icons-material/SendOutlined";
import Settings from "@mui/icons-material/SettingsOutlined";
import Shield from "@mui/icons-material/GppMaybeOutlined";
import ShieldPerson from "@mui/icons-material/AdminPanelSettingsOutlined";
import SidebarIcon from "@mui/icons-material/ViewSidebarOutlined";
import Sort from "@mui/icons-material/UnfoldMoreOutlined";
import Sound from "@mui/icons-material/VolumeUpOutlined";
import SoundOff from "@mui/icons-material/VolumeOffOutlined";
import Sparkle from "@mui/icons-material/AutoAwesomeOutlined";
import Star from "@mui/icons-material/StarBorderOutlined";
import Stop from "@mui/icons-material/StopOutlined";
import Tag from "@mui/icons-material/SellOutlined";
import Target from "@mui/icons-material/TrackChangesOutlined";
import Trash from "@mui/icons-material/DeleteOutlineOutlined";
import TrendDown from "@mui/icons-material/TrendingDownOutlined";
import TrendUp from "@mui/icons-material/TrendingUpOutlined";
import Truck from "@mui/icons-material/LocalShippingOutlined";
import Undo from "@mui/icons-material/UndoOutlined";
import Upload from "@mui/icons-material/FileUploadOutlined";
import Video from "@mui/icons-material/VideocamOutlined";
import View from "@mui/icons-material/VisibilityOutlined";
import ViewOff from "@mui/icons-material/VisibilityOffOutlined";
import Wallet from "@mui/icons-material/AccountBalanceWalletOutlined";
import Zoom from "@mui/icons-material/ZoomInOutlined";

/* Every icon the app uses, by what it means. One family, one line weight — add a
   name here rather than importing an icon in a screen, and never use an emoji. */
export const ICONS = {
  add: Add, alert: Alert, back: ArrowBack, next: ArrowForward, bank: Bank, barcode: Barcode, leave: Beach, bell: Bell,
  block: Block, bolt: Bolt, business: Business, calendar: Calendar, camera: Camera, cameraSwitch: Cameraswitch, torch: FlashlightOn, campaign: Campaign, cart: Cart,
  chart: Chart, chat: Chat, check: Check, checkCircle: CheckCircle, down: ChevronDown, left: ChevronLeft,
  right: ChevronRight, up: ChevronUp, clean: Clean, clock: Clock, close: Close, copy: Copy, crop: Crop,
  dashboard: Dashboard, doc: Doc, download: Download, edit: Edit, error: ErrorIcon, extension: Extension,
  fileCheck: FileCheck, filter: Filter, folder: Folder, full: Fullscreen, fullExit: FullscreenExit, grid: Grid, group: Group, hand: Hand, hash: Hash, help: Help,
  history: History, hourglass: Hourglass, image: ImageIcon, inbox: Inbox, info: Info, inventory: Inventory, key: Key,
  kanban: Kanban, layers: Layers, link: LinkIcon, list: ListIcon, lock: Lock, lookup: Lookup, logout: Logout, mail: Mail,
  menu: MenuIcon, minus: Minus, more: More, open: OpenNew, pause: Pause, payments: Payments, percent: Percent,
  person: Person, phone: Phone, pin: Pin, play: Play, printer: Printer, receipt: Receipt, refresh: Refresh,
  returns: Returns, rocket: Rocket, rupee: Rupee, save: Save, scan: Scan, search: Search, send: Send,
  settings: Settings, shield: Shield, admin: ShieldPerson, sidebar: SidebarIcon, sort: Sort, sound: Sound,
  soundOff: SoundOff, sparkle: Sparkle, star: Star, stop: Stop, tag: Tag, target: Target, trash: Trash,
  trendDown: TrendDown, trendUp: TrendUp, truck: Truck, undo: Undo, upload: Upload, video: Video, view: View,
  viewOff: ViewOff, wallet: Wallet, zoom: Zoom,
};

/** <Icon name="refresh" /> — sized to the text beside it. Decorative unless given a `label`. */
export function Icon({ name, size = 18, label, className = "", style }) {
  const Glyph = ICONS[name];
  if (!Glyph) return null;
  return (
    <Glyph
      className={`ui-icon ${className}`}
      style={{ fontSize: size, ...style }}
      aria-hidden={label ? undefined : true}
      titleAccess={label}
    />
  );
}
