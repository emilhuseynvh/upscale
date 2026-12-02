export type Lang = "az" | "en";

const az = {
  tagline: "Videonu süni intellektlə 4K keyfiyyətinə yüksəlt",
  login: "Daxil ol",
  register: "Qeydiyyat",
  name: "Ad",
  email: "E-poçt",
  password: "Şifrə",
  passwordHint: "Ən azı 8 simvol",
  logout: "Çıxış",
  authInvalid: "E-poçt və ya şifrə yanlışdır.",
  authExists: "Bu e-poçt artıq qeydiyyatdan keçib. Daxil olun.",
  authWeak: "Şifrə ən azı 8 simvol olmalıdır.",
  authEmail: "E-poçt ünvanını düzgün yazın.",
  authName: "Adınızı yazın.",
  networkError: "Serverlə əlaqə alınmadı. İnterneti yoxlayıb yenidən cəhd edin.",

  dropTitle: "Videonu bura sürüklə və ya seç",
  dropHint: "MP4, MOV, WebM, MKV · 1 GB-a qədər",
  chooseOther: "Başqa video seç",
  start: "4K-ya yüksəlt",
  reading: "Video oxunur...",
  modeBrowserTitle: "Sürətli rejim",
  modeBrowserDesc: "Emal bu kompüterin video kartında gedir. Bitənə qədər səhifəni açıq saxlayın.",
  modeCloudTitle: "Bulud rejimi",
  modeCloudDesc: (s: number) => `Emal serverdə gedir, səhifəni bağlaya bilərsiniz. ${s} saniyəyə qədər videolar.`,
  modeCloudMobile: "Telefonda emal buludda aparılır. Daha sürətli nəticə üçün kompüterdə Chrome istifadə edin.",
  tooLongCloud: (s: number) => `Bu rejimdə video ən çox ${s} saniyə ola bilər. Daha uzun videolar üçün kompüterdə Chrome və ya Edge istifadə edin.`,
  tooLongBrowser: (s: number) => `Video ən çox ${Math.round(s / 60)} dəqiqə ola bilər.`,
  tooBig: "Fayl 1 GB-dan böyükdür.",
  notVideo: "Bu fayl video deyil.",

  stepUpload: "Yüklənir",
  stepProcess: "AI ilə emal olunur",
  stepFinish: "Tamamlanır",
  stageEngine: "AI mühərriki yüklənir (yalnız ilk dəfə)...",
  stageModel: "AI model hazırlanır...",
  stageVideo: "Video açılır...",
  stageFirst: "İlk kadr emal olunur...",
  frames: (d: number, t: number) => `${d} / ${t} kadr`,
  left: (s: string) => `təxminən ${s} qalıb`,
  keepOpen: "Emal bitənə qədər bu səhifəni bağlamayın.",
  movedToCloud: "Bu cihazda sürətli rejim alınmadı, ona görə emal buludda davam edir. Səhifəni bağlaya bilərsiniz, nəticə siyahıda görünəcək.",
  uploadFailed: "Video yüklənmədi. Yenidən cəhd edin.",
  dismiss: "Bağla",

  jobs: "Videolarım",
  noJobs: "Hələ video yoxdur. Yuxarıdan ilk videonu yüklə.",
  stQueued: "Növbədə",
  stQueuedPos: (n: number) => `Növbədə · ${n}-ci`,
  stProcessing: "Emal olunur",
  stFinishing: "Tamamlanır",
  stDone: "Hazırdır",
  stFailed: "Alınmadı",
  inThisTab: "Bu səhifədə emal olunur",
  download: "Yüklə",
  preparing: "Hazırlanır...",
  remove: "Sil",
  removeConfirm: "Bu video silinsin?",
  failedGeneric: "Emal alınmadı. Yenidən cəhd edin.",
  failedTooLong: (s: number) => `Emal yarımçıq qaldı. ${s} saniyədən uzun videolar üçün səhifə kompüterdə açıq qalmalıdır.`,
  min: "dəq",
  sec: "san",
};

const en: typeof az = {
  tagline: "Upscale your video to 4K with AI",
  login: "Log in",
  register: "Sign up",
  name: "Name",
  email: "Email",
  password: "Password",
  passwordHint: "At least 8 characters",
  logout: "Log out",
  authInvalid: "Wrong email or password.",
  authExists: "This email is already registered. Please log in.",
  authWeak: "Password must be at least 8 characters.",
  authEmail: "Please enter a valid email address.",
  authName: "Please enter your name.",
  networkError: "Could not reach the server. Check your connection and try again.",

  dropTitle: "Drop a video here or choose one",
  dropHint: "MP4, MOV, WebM, MKV · up to 1 GB",
  chooseOther: "Choose another video",
  start: "Upscale to 4K",
  reading: "Reading video...",
  modeBrowserTitle: "Fast mode",
  modeBrowserDesc: "Processing runs on this computer's graphics card. Keep this page open until it finishes.",
  modeCloudTitle: "Cloud mode",
  modeCloudDesc: (s: number) => `Processing runs on our server, so you can close this page. Videos up to ${s} seconds.`,
  modeCloudMobile: "On phones, processing runs in the cloud. For faster results use Chrome on a computer.",
  tooLongCloud: (s: number) => `In this mode a video can be at most ${s} seconds. For longer videos use Chrome or Edge on a computer.`,
  tooLongBrowser: (s: number) => `Videos can be at most ${Math.round(s / 60)} minutes.`,
  tooBig: "The file is larger than 1 GB.",
  notVideo: "This file is not a video.",

  stepUpload: "Uploading",
  stepProcess: "Enhancing with AI",
  stepFinish: "Finishing",
  stageEngine: "Loading the AI engine (first time only)...",
  stageModel: "Preparing the AI model...",
  stageVideo: "Opening the video...",
  stageFirst: "Processing the first frame...",
  frames: (d: number, t: number) => `${d} / ${t} frames`,
  left: (s: string) => `about ${s} left`,
  keepOpen: "Keep this page open until processing finishes.",
  movedToCloud: "Fast mode did not work on this device, so processing continues in the cloud. You can close this page; the result will appear in the list.",
  uploadFailed: "The video could not be uploaded. Please try again.",
  dismiss: "Dismiss",

  jobs: "My videos",
  noJobs: "No videos yet. Upload your first one above.",
  stQueued: "In queue",
  stQueuedPos: (n: number) => `In queue · #${n}`,
  stProcessing: "Processing",
  stFinishing: "Finishing",
  stDone: "Ready",
  stFailed: "Failed",
  inThisTab: "Processing on this page",
  download: "Download",
  preparing: "Preparing...",
  remove: "Delete",
  removeConfirm: "Delete this video?",
  failedGeneric: "Processing failed. Please try again.",
  failedTooLong: (s: number) => `Processing was interrupted. Videos longer than ${s} seconds need the page to stay open on a computer.`,
  min: "min",
  sec: "sec",
};

export type Strings = typeof az;
export const strings: Record<Lang, Strings> = { az, en };

export function detectLang(): Lang {
  try {
    const saved = localStorage.getItem("upscale.lang");
    if (saved === "az" || saved === "en") return saved;
  } catch {}
  return navigator.language?.toLowerCase().startsWith("en") ? "en" : "az";
}

export function formatDuration(t: Strings, sec: number) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} ${t.sec}`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} ${t.min} ${r} ${t.sec}` : `${m} ${t.min}`;
}
