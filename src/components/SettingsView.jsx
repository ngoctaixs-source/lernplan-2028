import React from 'react';
import {
  Moon,
  Sun,
  Type,
  Languages,
  Volume2,
  VolumeX,
  Download,
  Upload,
  ShieldCheck,
  LogIn,
  LogOut,
  Calendar,
  Image as ImageIcon,
} from 'lucide-react';
import { ADMIN_EMAIL } from '../lib/supabase';
import { calcDaysUntil } from '../lib/seedData';
import { playTap } from '../lib/sound';

export default function SettingsView({
  darkMode,
  setDarkMode,
  fontScale,
  setFontScale,
  dictMode,
  setDictMode,
  showVn,
  setShowVn,
  ttsRate,
  setTtsRate,
  soundEnabled = true,
  setSoundEnabled = null,
  midtermDate,
  setMidtermDate,
  user,
  isAdmin,
  onOpenAuth,
  onSignOut,
  onExportJson,
  onExportFullJsonWithPhotos,
  exportingFullBackup = false,
  onTriggerImportJson,
}) {
  const daysLeft = calcDaysUntil(midtermDate);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="space-y-1">
        <h1 className="font-serif text-2xl sm:text-3xl font-medium text-slate-900 dark:text-white tracking-tight">
          Cài đặt
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Tùy chỉnh giao diện, hiển thị song ngữ, mốc thi và sao lưu dữ liệu.
        </p>
      </div>

      {/* Display & Study Preferences */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 studio-card divide-y divide-slate-100 dark:divide-slate-800">
        {/* Theme Dual Preview */}
        <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              {darkMode ? <Moon className="w-4 h-4 text-slate-200" /> : <Sun className="w-4 h-4 text-slate-700" />}
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Giao diện</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {darkMode ? 'Precision Dark · Nền than sâu tối giản' : 'Warm Paper · Nền giấy kem dịu mắt'}
              </p>
            </div>
          </div>
          <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold shrink-0">
            <button
              type="button"
              onClick={() => {
                playTap();
                setDarkMode(false);
              }}
              className={`px-3 py-1.5 rounded-lg transition ${
                !darkMode
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              Sáng
            </button>
            <button
              type="button"
              onClick={() => {
                playTap();
                setDarkMode(true);
              }}
              className={`px-3 py-1.5 rounded-lg transition ${
                darkMode
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Tối
            </button>
          </div>
        </div>

        {/* Midterm Date */}
        <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Calendar className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Ngày thi giữa kỳ (Zwischenprüfung)</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Còn <span className="font-mono font-semibold text-slate-900 dark:text-white">{daysLeft} ngày</span>
              </p>
            </div>
          </div>
          <input
            type="date"
            value={midtermDate || '2027-02-10'}
            onChange={(e) => e.target.value && setMidtermDate(e.target.value)}
            className="px-3 py-2 rounded-xl text-xs font-mono font-semibold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
          />
        </div>

        {/* Font Size */}
        <div className="p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Type className="w-4 h-4 text-slate-700 dark:text-slate-300" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Cỡ chữ</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Áp dụng cho toàn bộ bài học và đề thi</p>
            </div>
          </div>
          <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
            {[
              { id: 'sm', label: 'Nhỏ' },
              { id: 'md', label: 'Vừa' },
              { id: 'lg', label: 'Lớn' },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  playTap();
                  setFontScale(s.id);
                }}
                className={`px-3 py-1.5 rounded-lg transition ${
                  fontScale === s.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {/* Tactile UI Sound */}
        {setSoundEnabled && (
          <div className="p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                {soundEnabled ? (
                  <Volume2 className="w-4 h-4 text-slate-700 dark:text-slate-300" />
                ) : (
                  <VolumeX className="w-4 h-4 text-slate-400" />
                )}
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Âm thanh tương tác</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Phản hồi nhẹ khi lật thẻ, chọn đáp án và chuyển tab</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition ${
                soundEnabled
                  ? 'btn-studio-primary border-transparent'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              {soundEnabled ? 'Bật' : 'Tắt'}
            </button>
          </div>
        )}

        {/* Click-to-translate German */}
        <div className="p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Languages className="w-4 h-4 text-slate-700 dark:text-slate-300" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Tra từ trực tiếp</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Chạm bất kỳ từ tiếng Đức nào để xem nghĩa và giống từ</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              playTap();
              setDictMode((m) => !m);
            }}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition ${
              dictMode
                ? 'btn-studio-primary border-transparent'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            {dictMode ? 'Bật' : 'Tắt'}
          </button>
        </div>

        {/* Show Vietnamese translation */}
        <div className="p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Languages className="w-4 h-4 text-slate-700 dark:text-slate-300" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Hiển thị song ngữ mặc định</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Hiển thị bản tiếng Việt đi kèm bên dưới nội dung tiếng Đức</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              playTap();
              setShowVn((v) => !v);
            }}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition ${
              showVn
                ? 'btn-studio-primary border-transparent'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            {showVn ? 'Bật' : 'Tắt'}
          </button>
        </div>

        {/* German TTS Speed */}
        <div className="p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Volume2 className="w-4 h-4 text-slate-700 dark:text-slate-300" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Tốc độ phát âm tiếng Đức</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Điều chỉnh tốc độ đọc thuật ngữ và câu ví dụ</p>
            </div>
          </div>
          <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-mono font-semibold">
            {[0.8, 0.95, 1.1].map((rate) => (
              <button
                key={rate}
                type="button"
                onClick={() => {
                  playTap();
                  setTtsRate(rate);
                }}
                className={`px-2.5 py-1.5 rounded-lg transition ${
                  Math.abs(ttsRate - rate) < 0.05
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {rate}x
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Account & Backup */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 studio-card p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Tài khoản & Sao lưu dữ liệu</h2>

        <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800">
          {user ? (
            <>
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-slate-900 dark:text-white">{user.email}</p>
                {isAdmin && (
                  <p className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    <ShieldCheck className="w-3.5 h-3.5" /> Quyền quản trị (Toàn quyền cập nhật dữ liệu)
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition"
              >
                <LogOut className="w-3.5 h-3.5" /> Đăng xuất
              </button>
            </>
          ) : (
            <>
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-white">Chưa đăng nhập</p>
                <p className="text-[11px] text-slate-500">Đăng nhập {ADMIN_EMAIL} để quản lý và nạp tài liệu</p>
              </div>
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl btn-studio-primary text-xs font-semibold"
              >
                <LogIn className="w-3.5 h-3.5" /> Đăng nhập
              </button>
            </>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => {
              playTap();
              onExportJson?.();
            }}
            className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 transition"
          >
            <Download className="w-4 h-4" /> Sao lưu nhanh (JSON)
          </button>

          {isAdmin && onExportFullJsonWithPhotos && (
            <button
              type="button"
              disabled={exportingFullBackup}
              onClick={() => {
                playTap();
                onExportFullJsonWithPhotos();
              }}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 transition disabled:opacity-50"
            >
              <ImageIcon className="w-4 h-4" /> {exportingFullBackup ? 'Đang gom ảnh...' : 'Sao lưu kèm ảnh gốc'}
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                playTap();
                onTriggerImportJson?.();
              }}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 transition"
            >
              <Upload className="w-4 h-4" /> Khôi phục từ JSON
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
