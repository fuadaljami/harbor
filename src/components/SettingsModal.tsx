import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Anchor,
  ChevronLeft,
  ChevronRight,
  HardDrive,
  Keyboard,
  Monitor,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { formatHotkeyEvent } from "../lib/hotkey";
import { ipc, parseAppError } from "../lib/ipc";
import type {
  DockConfig,
  DockEdge,
  EdgeHandleStyle,
  MonitorDescriptor,
  SettingsUpdate,
} from "../types/dock";

interface SettingsModalProps {
  isOpen: boolean;
  dockExpanded?: boolean;
  config: DockConfig;
  monitors: MonitorDescriptor[];
  hotkeyWarning: string | null;
  isPortable: boolean;
  isRescanning: boolean;
  missingIds: string[];
  onClose: () => void;
  onRecordingChange?: (recording: boolean) => void;
  onSaveSettings: (settings: SettingsUpdate) => Promise<void>;
  onRescan: () => Promise<string[]>;
  onRemoveMissingItem: (id: string) => Promise<void>;
  onDismissMissing: (ids: string[]) => Promise<void>;
  onResetDefaults: () => Promise<void>;
}

export function SettingsModal({
  isOpen,
  dockExpanded = true,
  config,
  monitors,
  hotkeyWarning,
  isPortable,
  isRescanning,
  missingIds,
  onClose,
  onRecordingChange,
  onSaveSettings,
  onRescan,
  onRemoveMissingItem,
  onDismissMissing,
  onResetDefaults,
}: SettingsModalProps) {
  const [edge, setEdge] = useState<DockEdge>(config.edge);
  const [handleStyle, setHandleStyle] = useState<EdgeHandleStyle>(
    config.handle_style,
  );
  const [monitorName, setMonitorName] = useState<string>(
    config.monitor_name ?? "",
  );
  const [globalHotkey, setGlobalHotkey] = useState<string>(config.global_hotkey);
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [autoCollapseOnLaunch, setAutoCollapseOnLaunch] = useState(
    config.auto_collapse_on_launch,
  );
  const [autoCollapseOnBlur, setAutoCollapseOnBlur] = useState(
    config.auto_collapse_on_blur,
  );
  const [alwaysOnTop, setAlwaysOnTop] = useState(config.always_on_top);
  const [startWithWindows, setStartWithWindows] = useState(
    config.start_with_windows,
  );
  const [liveMonitors, setLiveMonitors] = useState<MonitorDescriptor[]>(monitors);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removingAll, setRemovingAll] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const prevIsOpenRef = useRef(false);
  const hotkeyInputRef = useRef<HTMLInputElement>(null);

  const savedMonitorDisconnected = useMemo(
    () =>
      monitorName !== "" &&
      !liveMonitors.some((m) => m.name === monitorName),
    [monitorName, liveMonitors],
  );

  const missingItems = useMemo(() => {
    if (missingIds.length === 0) return [];
    const idSet = new Set(missingIds);
    return config.items.filter((item) => idSet.has(item.id));
  }, [config.items, missingIds]);

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;
    if (!isOpen || wasOpen) return;

    setEdge(config.edge);
    setHandleStyle(config.handle_style);
    setMonitorName(config.monitor_name ?? "");
    setGlobalHotkey(config.global_hotkey);
    setRecordingHotkey(false);
    setAutoCollapseOnLaunch(config.auto_collapse_on_launch);
    setAutoCollapseOnBlur(config.auto_collapse_on_blur);
    setAlwaysOnTop(config.always_on_top);
    setStartWithWindows(config.start_with_windows);
    setLiveMonitors(monitors);
    setRemovingId(null);
    setRemovingAll(false);
    setConfirmReset(false);
    setErrorMsg(null);
    setSaving(false);

    void ipc
      .listMonitors()
      .then((list) => setLiveMonitors(list))
      .catch(() => {});
    // Intentionally initialize only on closed -> open transition so background config/monitors updates do not reset unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    const active = isOpen && dockExpanded && recordingHotkey;
    onRecordingChange?.(active);
    return () => {
      onRecordingChange?.(false);
    };
  }, [isOpen, dockExpanded, recordingHotkey, onRecordingChange]);

  useEffect(() => {
    if (!dockExpanded && recordingHotkey) {
      setRecordingHotkey(false);
    }
  }, [dockExpanded, recordingHotkey]);

  useEffect(() => {
    if (!isOpen || !dockExpanded || !recordingHotkey) {
      return undefined;
    }

    hotkeyInputRef.current?.focus();
    void ipc.setHotkeySuspended(true).catch(() => {});

    const onRecordKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" || e.code === "Escape") {
        setRecordingHotkey(false);
        return;
      }
      const combo = formatHotkeyEvent(e);
      if (combo) {
        setGlobalHotkey(combo);
        setRecordingHotkey(false);
      }
    };

    window.addEventListener("keydown", onRecordKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onRecordKeyDown, true);
      void ipc.setHotkeySuspended(false).catch(() => {});
    };
  }, [isOpen, dockExpanded, recordingHotkey]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (recordingHotkey) {
          setRecordingHotkey(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, recordingHotkey, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (recordingHotkey) {
      setRecordingHotkey(false);
    }
    const cleanedHotkey = globalHotkey.trim();
    if (!cleanedHotkey) {
      setErrorMsg("Global hotkey cannot be empty.");
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      await onSaveSettings({
        edge,
        handle_style: handleStyle,
        monitor_name: monitorName.trim() || null,
        auto_collapse_on_launch: autoCollapseOnLaunch,
        auto_collapse_on_blur: autoCollapseOnBlur,
        always_on_top: alwaysOnTop,
        start_with_windows: startWithWindows,
        global_hotkey: cleanedHotkey,
      });
      onClose();
    } catch (err) {
      setErrorMsg(parseAppError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const handleRescanClick = async () => {
    setErrorMsg(null);
    try {
      await onRescan();
    } catch (err) {
      setErrorMsg(parseAppError(err).message);
    }
  };

  const handleRemoveMissingItemClick = async (id: string) => {
    setErrorMsg(null);
    setRemovingId(id);
    try {
      await onRemoveMissingItem(id);
    } catch (err) {
      setErrorMsg(parseAppError(err).message);
    } finally {
      setRemovingId(null);
    }
  };

  const handleRemoveAllMissingClick = async () => {
    const ids = missingItems.map((item) => item.id);
    if (ids.length === 0) return;
    setErrorMsg(null);
    setRemovingAll(true);
    try {
      await onDismissMissing(ids);
    } catch (err) {
      setErrorMsg(parseAppError(err).message);
    } finally {
      setRemovingAll(false);
    }
  };

  const handleConfirmReset = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      await onResetDefaults();
      setConfirmReset(false);
    } catch (err) {
      setErrorMsg(parseAppError(err).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="absolute inset-0 z-40 bg-black/65 flex items-center justify-center p-2.5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Harbor Settings"
        className="w-full max-h-full rounded-lg bg-harbor-modal border border-white/[0.08] shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-harbor-border flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-harbor-textPrimary">
              Settings
            </h2>
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-harbor-rail border border-white/[0.06] text-[10px] font-semibold uppercase tracking-wider text-harbor-textSecondary">
              <HardDrive className="w-3 h-3 text-harbor-blurple" strokeWidth={1.75} />
              {isPortable ? "Portable" : "Installed"}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1 rounded text-harbor-textMuted hover:text-harbor-textPrimary hover:bg-harbor-hover transition-colors"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSave(e)}
          className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-3.5 text-xs"
        >
          {hotkeyWarning && (
            <div className="p-2.5 rounded-md bg-harbor-warning/15 border border-harbor-warning/40 flex items-start gap-2 text-harbor-textPrimary">
              <AlertTriangle
                className="w-4 h-4 text-harbor-warning shrink-0 mt-0.5"
                strokeWidth={1.75}
              />
              <span className="text-[11.5px] leading-snug">{hotkeyWarning}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="settings-monitor"
              className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-harbor-textMuted mb-1"
            >
              <Monitor className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Display Monitor</span>
            </label>
            <select
              id="settings-monitor"
              value={monitorName}
              onChange={(e) => setMonitorName(e.target.value)}
              className="w-full px-2.5 py-2 rounded-md bg-harbor-rail border border-white/[0.06] text-[12.5px] text-harbor-textPrimary focus:outline-none focus:border-harbor-blurple"
            >
              <option value="">Primary Display (Auto)</option>
              {savedMonitorDisconnected && (
                <option value={monitorName}>
                  {monitorName} (Disconnected)
                </option>
              )}
              {liveMonitors.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-harbor-textMuted mb-1.5">
              Dock Edge
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {(["Left", "Right"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => setEdge(side)}
                  className={`py-1.5 rounded-md font-medium transition-colors ${
                    edge === side
                      ? "bg-harbor-blurple text-white"
                      : "bg-harbor-rail text-harbor-textSecondary hover:bg-harbor-hover hover:text-harbor-textPrimary"
                  }`}
                >
                  {side} Edge
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-harbor-textMuted mb-1.5">
              Edge Handle Style
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  {
                    value: "chevron",
                    label: "Chevron",
                    Icon: edge === "Right" ? ChevronLeft : ChevronRight,
                  },
                  {
                    value: "anchor",
                    label: "Anchor",
                    Icon: Anchor,
                  },
                ] as const
              ).map(({ value, label, Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setHandleStyle(value)}
                  aria-pressed={handleStyle === value}
                  className={`py-1.5 px-2.5 rounded-md font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    handleStyle === value
                      ? "bg-harbor-blurple text-white"
                      : "bg-harbor-rail text-harbor-textSecondary hover:bg-harbor-hover hover:text-harbor-textPrimary"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="settings-hotkey"
              className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-harbor-textMuted mb-1"
            >
              <Keyboard className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Global Toggle Hotkey</span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                ref={hotkeyInputRef}
                id="settings-hotkey"
                type="text"
                value={recordingHotkey ? "Press key combo..." : globalHotkey}
                readOnly={recordingHotkey}
                onChange={(e) => {
                  if (!recordingHotkey) setGlobalHotkey(e.target.value);
                }}
                className={`flex-1 min-w-0 px-2.5 py-2 rounded-md bg-harbor-rail border text-[12.5px] focus:outline-none ${
                  recordingHotkey
                    ? "border-harbor-blurple text-harbor-blurple"
                    : "border-white/[0.06] text-harbor-textPrimary focus:border-harbor-blurple"
                }`}
              />
              <button
                type="button"
                onClick={() => setRecordingHotkey((prev) => !prev)}
                className={`px-2.5 py-2 rounded-md font-medium shrink-0 transition-colors ${
                  recordingHotkey
                    ? "bg-harbor-blurple text-white"
                    : "bg-harbor-hover hover:bg-harbor-active text-harbor-textPrimary"
                }`}
              >
                {recordingHotkey ? "Cancel" : "Record"}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-harbor-textMuted">
              Behavior
            </span>

            {[
              {
                label: "Auto-collapse after launching item",
                checked: autoCollapseOnLaunch,
                onChange: setAutoCollapseOnLaunch,
              },
              {
                label: "Auto-collapse when dock loses focus",
                checked: autoCollapseOnBlur,
                onChange: setAutoCollapseOnBlur,
              },
              {
                label: "Keep dock always on top",
                checked: alwaysOnTop,
                onChange: setAlwaysOnTop,
              },
              {
                label: "Start Harbor with Windows",
                checked: startWithWindows,
                onChange: setStartWithWindows,
              },
            ].map((toggle) => (
              <label
                key={toggle.label}
                className="flex items-center justify-between px-2.5 py-1.5 rounded-md bg-harbor-rail cursor-pointer hover:bg-harbor-hover/70 transition-colors"
              >
                <span className="text-harbor-textSecondary">
                  {toggle.label}
                </span>
                <input
                  type="checkbox"
                  checked={toggle.checked}
                  onChange={(e) => toggle.onChange(e.target.checked)}
                  className="rounded border-white/20 bg-harbor-panel text-harbor-blurple focus:ring-harbor-blurple"
                />
              </label>
            ))}
          </div>

          <div className="flex flex-col gap-2 pt-1 border-t border-harbor-border">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-harbor-textMuted">
              Library Maintenance
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isRescanning || saving}
                onClick={() => void handleRescanClick()}
                className="flex-1 py-1.5 px-2.5 rounded-md bg-harbor-hover hover:bg-harbor-active text-harbor-textPrimary font-medium flex items-center justify-center gap-1.5 disabled:opacity-60 transition-colors"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isRescanning ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                />
                <span>{isRescanning ? "Scanning..." : "Rescan System"}</span>
              </button>

              {!confirmReset ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmReset(true)}
                  className="py-1.5 px-2.5 rounded-md bg-harbor-rail hover:bg-harbor-danger/20 hover:text-harbor-danger text-harbor-textSecondary font-medium flex items-center gap-1.5 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Reset Defaults</span>
                </button>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleConfirmReset()}
                    className="py-1.5 px-2.5 rounded-md bg-harbor-danger hover:bg-harbor-danger/90 text-white font-medium transition-colors"
                  >
                    Confirm Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="py-1.5 px-2 rounded-md bg-harbor-hover text-harbor-textPrimary font-medium"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {missingItems.length > 0 && (
              <div className="p-2.5 rounded-md bg-harbor-rail border border-harbor-warning/40 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <AlertTriangle
                      className="w-3.5 h-3.5 text-harbor-warning shrink-0"
                      strokeWidth={1.75}
                    />
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-harbor-warning">
                      Missing Shortcuts ({missingItems.length})
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={saving || removingAll || removingId !== null}
                    onClick={() => void handleRemoveAllMissingClick()}
                    className="px-2 py-1 rounded bg-harbor-danger/20 hover:bg-harbor-danger text-harbor-danger hover:text-white text-[11px] font-medium shrink-0 disabled:opacity-50 transition-colors"
                  >
                    {removingAll ? "Removing..." : "Remove All"}
                  </button>
                </div>

                <div className="max-h-36 overflow-y-auto flex flex-col gap-1.5 pr-0.5">
                  {missingItems.map((item) => (
                    <div
                      key={item.id}
                      className="px-2 py-1.5 rounded bg-harbor-panel border border-white/[0.05] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium text-harbor-textPrimary truncate">
                          {item.name}
                        </div>
                        <div
                          title={item.path}
                          className="text-[10.5px] text-harbor-textMuted truncate"
                        >
                          {item.path}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={saving || removingAll || removingId !== null}
                        onClick={() =>
                          void handleRemoveMissingItemClick(item.id)
                        }
                        className="px-2 py-1 rounded bg-harbor-hover hover:bg-harbor-danger text-harbor-textSecondary hover:text-white text-[11px] font-medium shrink-0 disabled:opacity-50 transition-colors"
                      >
                        {removingId === item.id ? "Removing..." : "Remove"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="px-2.5 py-2 rounded-md bg-harbor-danger/15 border border-harbor-danger/40 text-xs text-harbor-textPrimary">
              {errorMsg}
            </div>
          )}

          <div className="pt-2 border-t border-harbor-border flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-md bg-harbor-hover hover:bg-harbor-active text-harbor-textPrimary font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-3.5 py-1.5 rounded-md bg-harbor-blurple hover:bg-harbor-blurpleHover text-white font-medium disabled:opacity-60 transition-colors"
            >
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
