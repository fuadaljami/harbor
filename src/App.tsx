import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { AddEditModal } from "./components/AddEditModal";
import { BottomControlBar } from "./components/BottomControlBar";
import { CategoryRail, type RailCategory } from "./components/CategoryRail";
import { ContextMenu } from "./components/ContextMenu";
import { DockHeader } from "./components/DockHeader";
import { EdgeHandle } from "./components/EdgeHandle";
import { SearchBar } from "./components/SearchBar";
import { ShortcutList } from "./components/ShortcutList";
import { SettingsModal } from "./components/SettingsModal";
import {
  ToastContainer,
  type ToastMessage,
  type ToastVariant,
} from "./components/ToastContainer";
import { useIconStore } from "./hooks/useIconStore";
import { useKeyboardNav } from "./hooks/useKeyboardNav";
import { DockBoundsProvider, type DockHorizontalBounds } from "./lib/dockBounds";
import { ipc, isTauriRuntime, parseAppError } from "./lib/ipc";
import { getVisibleShortcutIds } from "./lib/keyboard";
import type {
  Category,
  DockConfig,
  DockItem,
  MonitorDescriptor,
  NewItemInput,
  SettingsUpdate,
  SystemToolKind,
  UpdateItemInput,
  WindowLayoutState,
} from "./types/dock";

interface ContextMenuState {
  item: DockItem;
  x: number;
  y: number;
}

const VALID_CATEGORIES = new Set<RailCategory>([
  "All",
  "Games",
  "Apps",
  "Tools",
]);

function normalizeSelectedCategory(raw: string): RailCategory {
  return VALID_CATEGORIES.has(raw as RailCategory)
    ? (raw as RailCategory)
    : "All";
}

function sortGroupItems(items: DockItem[], category: Category): DockItem[] {
  const inCat = items.filter((i) => i.category === category);
  return [...inCat.filter((i) => i.pinned), ...inCat.filter((i) => !i.pinned)];
}

export default function App() {
  const [config, setConfig] = useState<DockConfig | null>(null);
  const [layout, setLayout] = useState<WindowLayoutState | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [isRetryingInit, setIsRetryingInit] = useState<boolean>(false);
  const [initAttempt, setInitAttempt] = useState<number>(0);
  const [monitors, setMonitors] = useState<MonitorDescriptor[]>([]);
  const [hotkeyWarning, setHotkeyWarning] = useState<string | null>(null);
  const [isPortable, setIsPortable] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<
    Record<Category, boolean>
  >({
    Games: false,
    Apps: false,
    Tools: false,
  });
  const [isRescanning, setIsRescanning] = useState<boolean>(false);
  const [missingIds, setMissingIds] = useState<string[]>([]);
  const [isDropHover, setIsDropHover] = useState<boolean>(false);

  const [isClosing, setIsClosing] = useState<boolean>(false);
  const [panelVisible, setPanelVisible] = useState<boolean>(false);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [addEditOpen, setAddEditOpen] = useState<boolean>(false);
  const [editingItem, setEditingItem] = useState<DockItem | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [hotkeyRecording, setHotkeyRecording] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const dockShellRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<WindowLayoutState | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingCollapseEpochRef = useRef<number | null>(null);
  const collapseFallbackTimerRef = useRef<number | null>(null);
  const expandRafRef = useRef<number | null>(null);
  const selectedCategoryRef = useRef<RailCategory>("All");
  const categorySeqRef = useRef<number>(0);
  const toastSeqRef = useRef<number>(0);

  const pushToast = useCallback(
    (variant: ToastVariant, title: string, detail?: string) => {
      toastSeqRef.current += 1;
      const id = `toast-${toastSeqRef.current}`;
      setToasts((prev) => [...prev.slice(-3), { id, variant, title, detail }]);
      const ttl = variant === "error" || variant === "warning" ? 5500 : 3500;
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleUnknownError = useCallback(
    (err: unknown) => {
      const parsed = parseAppError(err);
      if (parsed.kind === "launch_cancelled") {
        pushToast("info", "Launch cancelled");
      } else {
        pushToast("error", "Operation failed", parsed.message);
      }
    },
    [pushToast],
  );

  const clearCollapseFallbackTimer = useCallback(() => {
    if (collapseFallbackTimerRef.current !== null) {
      window.clearTimeout(collapseFallbackTimerRef.current);
      collapseFallbackTimerRef.current = null;
    }
  }, []);

  const clearExpandRaf = useCallback(() => {
    if (expandRafRef.current !== null) {
      cancelAnimationFrame(expandRafRef.current);
      expandRafRef.current = null;
    }
  }, []);

  const applyLayoutState = useCallback(
    (nextLayout: WindowLayoutState) => {
      const prev = layoutRef.current;
      const becameExpanded = !prev?.expanded && nextLayout.expanded;
      layoutRef.current = nextLayout;
      setLayout(nextLayout);

      if (nextLayout.expanded) {
        pendingCollapseEpochRef.current = null;
        clearCollapseFallbackTimer();
        clearExpandRaf();
        setIsClosing(false);
        if (becameExpanded || !prev) {
          setPanelVisible(false);
          expandRafRef.current = requestAnimationFrame(() => {
            expandRafRef.current = null;
            setPanelVisible(true);
          });
        } else {
          setPanelVisible(true);
        }
      } else {
        pendingCollapseEpochRef.current = null;
        clearCollapseFallbackTimer();
        clearExpandRaf();
        setIsClosing(false);
        setPanelVisible(false);
        setContextMenu(null);
        setHotkeyRecording(false);
      }
    },
    [clearCollapseFallbackTimer, clearExpandRaf],
  );

  const commitCollapseOnce = useCallback(
    async (epoch: number) => {
      if (pendingCollapseEpochRef.current !== epoch) {
        return;
      }
      pendingCollapseEpochRef.current = null;
      clearCollapseFallbackTimer();
      try {
        await ipc.commitCollapseWindow(epoch);
      } catch (err) {
        if (layoutRef.current?.expanded) {
          setIsClosing(false);
          setPanelVisible(true);
        }
        handleUnknownError(err);
      }
    },
    [clearCollapseFallbackTimer, handleUnknownError],
  );

  const { getIconUrl, requestIcon, invalidateIcon } = useIconStore(
    config?.items ?? [],
  );

  const selectedCategory: RailCategory = config
    ? normalizeSelectedCategory(config.selected_category)
    : "All";

  useEffect(() => {
    selectedCategoryRef.current = selectedCategory;
  }, [selectedCategory]);

  // Native WebView2 context menu & production shortcut hardening.
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      // Prevent WebView2 native menu without calling stopPropagation so ShortcutCard still opens ContextMenu.
      e.preventDefault();
    };

    window.addEventListener("contextmenu", handleContextMenu);

    if (import.meta.env.DEV) {
      return () => {
        window.removeEventListener("contextmenu", handleContextMenu);
      };
    }

    const handleProdKeyDown = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      if (
        e.key === "F5" ||
        (ctrlOrMeta && (lower === "r" || lower === "p")) ||
        (ctrlOrMeta &&
          (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0"))
      ) {
        e.preventDefault();
      }
    };

    const handleProdWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
      }
    };

    window.addEventListener("keydown", handleProdKeyDown);
    window.addEventListener("wheel", handleProdWheel, { passive: false });
    return () => {
      window.removeEventListener("contextmenu", handleContextMenu);
      window.removeEventListener("keydown", handleProdKeyDown);
      window.removeEventListener("wheel", handleProdWheel);
    };
  }, []);

  // Load initial state and subscribe to Rust window/drop/hotkey events.
  useEffect(() => {
    let active = true;
    let initCompleted = false;
    let receivedConfigEvent = false;
    let receivedLayoutEvent = false;
    let receivedHotkeyWarningEvent = false;
    const unlisteners: Array<() => void> = [];

    const registerListener = async (
      promise: Promise<() => void>,
    ): Promise<boolean> => {
      const unlisten = await promise;
      if (!active) {
        unlisten();
        return false;
      }
      unlisteners.push(unlisten);
      return true;
    };

    const init = async () => {
      setIsRetryingInit(true);
      try {
        if (
          !(await registerListener(
            ipc.onLayoutChanged((nextLayout) => {
              if (!active) return;
              receivedLayoutEvent = true;
              applyLayoutState(nextLayout);
            }),
          ))
        ) {
          return;
        }

        if (
          !(await registerListener(
            ipc.onConfigUpdated((nextConfig) => {
              if (!active) return;
              receivedConfigEvent = true;
              setConfig(nextConfig);
            }),
          ))
        ) {
          return;
        }

        if (
          !(await registerListener(
            ipc.onRequestCollapse(({ epoch }) => {
              if (!active) return;
              clearCollapseFallbackTimer();
              pendingCollapseEpochRef.current = epoch;
              setContextMenu(null);
              setIsClosing(true);
              setPanelVisible(false);
              collapseFallbackTimerRef.current = window.setTimeout(() => {
                if (!active) return;
                void commitCollapseOnce(epoch);
              }, 165);
            }),
          ))
        ) {
          return;
        }

        if (
          !(await registerListener(
            ipc.onHotkeyWarning((warning) => {
              if (!active) return;
              receivedHotkeyWarningEvent = true;
              setHotkeyWarning(warning);
              if (warning) {
                pushToast("warning", "Global Hotkey Unavailable", warning);
              }
            }),
          ))
        ) {
          return;
        }

        if (
          !(await registerListener(
            ipc.onFileDropHover(() => {
              if (!active) return;
              setIsDropHover(true);
            }),
          ))
        ) {
          return;
        }

        if (
          !(await registerListener(
            ipc.onFileDropLeave(() => {
              if (!active) return;
              setIsDropHover(false);
            }),
          ))
        ) {
          return;
        }

        if (
          !(await registerListener(
            ipc.onFileDrop(async (paths) => {
              if (!active) return;
              setIsDropHover(false);
              if (paths.length === 0) return;
              const targetCat: Category =
                selectedCategoryRef.current === "All"
                  ? "Apps"
                  : selectedCategoryRef.current;
              try {
                const res = await ipc.pinDroppedFiles(paths, targetCat);
                if (!active) return;
                setConfig(res.config);
                if (res.added > 0) {
                  pushToast(
                    "success",
                    `Pinned ${res.added} ${res.added === 1 ? "shortcut" : "shortcuts"} to ${targetCat}`,
                  );
                } else if (res.skipped > 0) {
                  pushToast(
                    "info",
                    "No new shortcuts added",
                    "Dropped items were already pinned or invalid.",
                  );
                }
              } catch (err) {
                if (!active) return;
                handleUnknownError(err);
              }
            }),
          ))
        ) {
          return;
        }

        const initial = await ipc.getInitialState();
        if (!active) return;

        if (!receivedConfigEvent) {
          setConfig(initial.config);
        }
        if (!receivedLayoutEvent) {
          applyLayoutState(initial.layout);
        }
        setMonitors(initial.monitors);
        if (!receivedHotkeyWarningEvent) {
          setHotkeyWarning(initial.hotkey_warning);
          if (initial.hotkey_warning) {
            pushToast("warning", "Global Hotkey Collision", initial.hotkey_warning);
          }
        }
        setIsPortable(initial.is_portable);

        initCompleted = true;
        setInitError(null);
        setIsRetryingInit(false);
      } catch (err) {
        if (!active) return;
        setIsRetryingInit(false);
        if (!initCompleted) {
          setInitError(parseAppError(err).message);
          void ipc.expandDock().catch(() => {});
        } else {
          handleUnknownError(err);
        }
      }
    };

    void init();
    return () => {
      active = false;
      clearCollapseFallbackTimer();
      clearExpandRaf();
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [
    initAttempt,
    applyLayoutState,
    clearCollapseFallbackTimer,
    clearExpandRaf,
    commitCollapseOnce,
    handleUnknownError,
    pushToast,
  ]);

  const counts = useMemo(() => {
    const items = config?.items ?? [];
    return {
      All: items.length,
      Games: items.filter((i) => i.category === "Games").length,
      Apps: items.filter((i) => i.category === "Apps").length,
      Tools: items.filter((i) => i.category === "Tools").length,
    } satisfies Record<RailCategory, number>;
  }, [config?.items]);

  const registerCardRef = useCallback(
    (id: string, el: HTMLDivElement | null) => {
      if (el) {
        cardRefs.current.set(id, el);
      } else {
        cardRefs.current.delete(id);
      }
    },
    [],
  );

  const handleExpand = useCallback(async () => {
    try {
      await ipc.expandDock();
    } catch (err) {
      handleUnknownError(err);
    }
  }, [handleUnknownError]);

  const handleRequestCollapse = useCallback(async () => {
    try {
      await ipc.requestCollapseDock();
    } catch (err) {
      handleUnknownError(err);
    }
  }, [handleUnknownError]);

  const handleSelectCategory = useCallback(
    async (category: RailCategory) => {
      categorySeqRef.current += 1;
      const reqSeq = categorySeqRef.current;
      const prevCategory = selectedCategoryRef.current;
      setFocusedItemId(null);
      setConfig((prev) =>
        prev ? { ...prev, selected_category: category } : prev,
      );
      try {
        const next = await ipc.setSelectedCategory(category);
        if (categorySeqRef.current === reqSeq) {
          setConfig(next);
        }
      } catch (err) {
        if (categorySeqRef.current === reqSeq) {
          setConfig((prev) =>
            prev ? { ...prev, selected_category: prevCategory } : prev,
          );
          handleUnknownError(err);
        }
      }
    },
    [handleUnknownError],
  );

  const handleTogglePin = useCallback(async () => {
    if (!layout) return;
    try {
      await ipc.setPinned(!layout.pinned);
    } catch (err) {
      handleUnknownError(err);
    }
  }, [layout, handleUnknownError]);

  const handleToggleEdge = useCallback(async () => {
    if (!layout) return;
    const nextEdge = layout.edge === "Left" ? "Right" : "Left";
    try {
      const nextLayout = await ipc.setEdge(nextEdge);
      setConfig((prev) => (prev ? { ...prev, edge: nextEdge } : prev));
      applyLayoutState(nextLayout);
    } catch (err) {
      handleUnknownError(err);
    }
  }, [layout, applyLayoutState, handleUnknownError]);

  const handleRescan = useCallback(async (): Promise<string[]> => {
    setIsRescanning(true);
    try {
      const res = await ipc.rescanShortcuts();
      setConfig(res.config);
      setMissingIds(res.rescan.missing_ids);
      const added = res.rescan.added;
      const missingCount = res.rescan.missing_ids.length;
      const missingNotice =
        missingCount > 0
          ? `${missingCount} missing ${missingCount === 1 ? "shortcut" : "shortcuts"} found — review them in Settings → Missing Shortcuts.`
          : undefined;

      if (res.rescan.warning) {
        pushToast(
          "warning",
          added > 0
            ? `Discovered ${added} ${added === 1 ? "shortcut" : "shortcuts"} (scan incomplete)`
            : "System scan completed with warnings",
          missingNotice
            ? `${res.rescan.warning} ${missingNotice}`
            : res.rescan.warning,
        );
      } else if (added > 0) {
        pushToast(
          "success",
          `Discovered ${added} new ${added === 1 ? "shortcut" : "shortcuts"}`,
          missingNotice,
        );
      } else {
        pushToast(
          "info",
          "System scan complete",
          missingNotice ?? "All shortcuts are up to date.",
        );
      }
      return res.rescan.missing_ids;
    } catch (err) {
      handleUnknownError(err);
      return [];
    } finally {
      setIsRescanning(false);
    }
  }, [handleUnknownError, pushToast]);

  const handleLaunch = useCallback(
    async (item: DockItem, runAsAdmin?: boolean) => {
      try {
        const res = await ipc.launchItem(item.id, runAsAdmin);
        setConfig(res.config);
        if (res.warning) {
          pushToast("warning", "Launch count not saved", res.warning);
        }
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError, pushToast],
  );

  const handleSystemTool = useCallback(
    async (tool: SystemToolKind) => {
      try {
        await ipc.launchSystemTool(tool);
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError],
  );

  const handleToggleItemPin = useCallback(
    async (item: DockItem) => {
      try {
        const next = await ipc.toggleItemPin(item.id);
        setConfig(next);
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError],
  );

  const handleOpenLocation = useCallback(
    async (item: DockItem) => {
      try {
        await ipc.openFileLocation(item.id);
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError],
  );

  const handleMoveCategory = useCallback(
    async (item: DockItem, nextCategory: Category) => {
      try {
        const next = await ipc.moveItemCategory(item.id, nextCategory);
        setConfig(next);
        pushToast("info", `Moved ${item.name} to ${nextCategory}`);
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError, pushToast],
  );

  const handleReorderGroup = useCallback(
    async (category: Category, pinned: boolean, orderedIds: string[]) => {
      try {
        const next = await ipc.reorderItems(category, pinned, orderedIds);
        setConfig(next);
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError],
  );

  const handleMoveStep = useCallback(
    async (item: DockItem, direction: "up" | "down") => {
      if (!config) return;
      const subgroup = config.items.filter(
        (i) => i.category === item.category && i.pinned === item.pinned,
      );
      const idx = subgroup.findIndex((i) => i.id === item.id);
      if (idx < 0) return;
      const targetIdx = direction === "up" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= subgroup.length) return;
      const ids = subgroup.map((i) => i.id);
      const moved = ids.splice(idx, 1)[0];
      if (!moved) return;
      ids.splice(targetIdx, 0, moved);
      await handleReorderGroup(item.category, item.pinned, ids);
    },
    [config, handleReorderGroup],
  );

  const handleRemoveItem = useCallback(
    async (item: DockItem) => {
      try {
        const next = await ipc.removeItem(item.id);
        setConfig(next);
        setMissingIds((prev) => prev.filter((id) => id !== item.id));
        pushToast("info", `Removed ${item.name}`);
      } catch (err) {
        handleUnknownError(err);
      }
    },
    [handleUnknownError, pushToast],
  );

  const handleSaveNewItem = useCallback(
    async (input: NewItemInput) => {
      const next = await ipc.addItem(input);
      setConfig(next);
      pushToast("success", `Added ${input.name}`);
    },
    [pushToast],
  );

  const handleSaveEditItem = useCallback(
    async (input: UpdateItemInput) => {
      const next = await ipc.updateItem(input);
      invalidateIcon(input.id);
      setConfig(next);
      pushToast("success", `Updated ${input.name}`);
    },
    [invalidateIcon, pushToast],
  );

  const handleSaveSettings = useCallback(
    async (settings: SettingsUpdate) => {
      const res = await ipc.updateSettings(settings);
      setConfig(res.config);
      applyLayoutState(res.layout);
      setHotkeyWarning(res.hotkey_warning);
      pushToast("success", "Settings saved");
    },
    [applyLayoutState, pushToast],
  );

  const handleRemoveMissingItem = useCallback(
    async (id: string) => {
      const next = await ipc.removeItem(id);
      setConfig(next);
      setMissingIds((prev) => prev.filter((missingId) => missingId !== id));
      pushToast("info", "Removed missing shortcut");
    },
    [pushToast],
  );

  const handleDismissMissing = useCallback(
    async (ids: string[]) => {
      const next = await ipc.dismissMissingItems(ids);
      setConfig(next);
      const removedSet = new Set(ids);
      setMissingIds((prev) => prev.filter((id) => !removedSet.has(id)));
      pushToast(
        "info",
        `Removed ${ids.length} missing ${ids.length === 1 ? "shortcut" : "shortcuts"}`,
      );
    },
    [pushToast],
  );

  const handleResetDefaults = useCallback(async () => {
    const next = await ipc.resetToDefaults();
    setConfig(next);
    setMissingIds([]);
    pushToast("success", "Restored discovered defaults");
  }, [pushToast]);

  const handleToggleSection = useCallback((category: Category) => {
    setCollapsedSections((prev) => ({
      ...prev,
      [category]: !prev[category],
    }));
  }, []);

  const itemsById = useMemo(() => {
    const map = new Map<string, DockItem>();
    for (const item of config?.items ?? []) {
      map.set(item.id, item);
    }
    return map;
  }, [config?.items]);

  const visibleShortcutIds = useMemo(
    () =>
      getVisibleShortcutIds(
        config?.items ?? [],
        selectedCategory,
        searchQuery,
        collapsedSections,
      ),
    [config?.items, selectedCategory, searchQuery, collapsedSections],
  );

  const handleCloseActiveModal = useCallback(() => {
    if (addEditOpen) {
      setAddEditOpen(false);
      setEditingItem(null);
    } else if (settingsOpen) {
      setSettingsOpen(false);
    }
  }, [addEditOpen, settingsOpen]);

  const handleClearSearch = useCallback(() => {
    setSearchQuery("");
    setFocusedItemId(null);
  }, []);

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const handleCloseAddEdit = useCallback(() => {
    setAddEditOpen(false);
    setEditingItem(null);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  useKeyboardNav({
    expanded: Boolean(layout?.expanded),
    isClosing,
    selectedCategory,
    itemsById,
    visibleIds: visibleShortcutIds,
    highlightedId: focusedItemId,
    searchQuery,
    modalOpen: addEditOpen || settingsOpen,
    contextMenuOpen: contextMenu !== null,
    hotkeyRecorderActive: hotkeyRecording,
    searchInputRef,
    cardRefs,
    onHighlightChange: setFocusedItemId,
    onSelectCategory: (cat) => void handleSelectCategory(cat),
    onClearSearch: handleClearSearch,
    onCollapseDock: () => void handleRequestCollapse(),
    onCloseContextMenu: handleCloseContextMenu,
    onCloseModal: handleCloseActiveModal,
    onLaunchItem: (item, runAsAdmin) => void handleLaunch(item, runAsAdmin),
  });

  const getDockHorizontalBounds = useCallback((): DockHorizontalBounds => {
    if (isTauriRuntime()) {
      return { minX: 0, maxX: 380 };
    }
    const el = dockShellRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        return { minX: rect.left, maxX: rect.right };
      }
    }
    return { minX: 0, maxX: window.innerWidth };
  }, []);

  const contextSubgroup = useMemo(() => {
    if (!contextMenu || !config) {
      return { canMoveUp: false, canMoveDown: false };
    }
    const group = sortGroupItems(config.items, contextMenu.item.category).filter(
      (i) => i.pinned === contextMenu.item.pinned,
    );
    const idx = group.findIndex((i) => i.id === contextMenu.item.id);
    return {
      canMoveUp: idx > 0,
      canMoveDown: idx >= 0 && idx < group.length - 1,
    };
  }, [contextMenu, config]);

  const handleRetryInit = useCallback(() => {
    setInitAttempt((prev) => prev + 1);
  }, []);

  if (initError && (!config || !layout)) {
    return (
      <div className="w-full h-full flex items-center justify-center p-4 bg-harbor-rail/95 overflow-y-auto">
        <div
          role="alert"
          className="w-full max-w-[340px] rounded-xl bg-harbor-panel border border-harbor-border shadow-2xl p-4 flex flex-col gap-3 text-harbor-textPrimary"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="w-5 h-5 text-harbor-danger shrink-0 mt-0.5"
              strokeWidth={1.75}
            />
            <div className="min-w-0 flex-1">
              <h1 className="text-[13.5px] font-semibold leading-tight">
                Failed to load Harbor
              </h1>
              <p className="mt-1 text-xs text-harbor-textSecondary break-words leading-relaxed">
                {initError}
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={isRetryingInit}
              onClick={handleRetryInit}
              className="px-3 py-1.5 rounded-md bg-harbor-blurple hover:bg-harbor-blurpleHover disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <RotateCcw
                className={`w-3.5 h-3.5 ${isRetryingInit ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
              <span>{isRetryingInit ? "Retrying..." : "Retry"}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!config || !layout) {
    return <div className="w-full h-full bg-transparent" />;
  }

  const isRight = layout.edge === "Right";
  const inBrowserPreview = !isTauriRuntime();

  const collapsedHandle = (
    <EdgeHandle
      expanded={false}
      edge={layout.edge}
      handleStyle={config.handle_style}
      onExpand={() => void handleExpand()}
      onCollapse={() => void handleRequestCollapse()}
      onError={handleUnknownError}
    />
  );

  if (!layout.expanded && !isClosing) {
    if (inBrowserPreview) {
      return (
        <div className="w-full h-full bg-[#0E0F12]/90 relative overflow-hidden">
          <div
            style={{ top: `${Math.round(layout.top_position)}px` }}
            className={`absolute ${isRight ? "right-0" : "left-0"}`}
          >
            {collapsedHandle}
          </div>
        </div>
      );
    }
    return <div className="w-[24px] h-[84px] bg-transparent">{collapsedHandle}</div>;
  }

  const slideTransformClass =
    panelVisible && !isClosing
      ? "opacity-100 translate-x-0"
      : isRight
        ? "opacity-0 translate-x-full"
        : "opacity-0 -translate-x-full";

  const expandedContent = (
    <DockBoundsProvider value={getDockHorizontalBounds}>
      <div
        style={
          inBrowserPreview
            ? { height: `${Math.round(layout.dock_height)}px` }
            : undefined
        }
        className={`w-[380px] ${inBrowserPreview ? "" : "h-full"} bg-transparent overflow-hidden`}
      >
        <div
          onTransitionEnd={(e) => {
            if (
              e.target === e.currentTarget &&
              (e.propertyName === "transform" || e.propertyName === "opacity") &&
              isClosing &&
              pendingCollapseEpochRef.current !== null
            ) {
              void commitCollapseOnce(pendingCollapseEpochRef.current);
            }
          }}
          className={`w-[380px] h-full transition-[transform,opacity] ease-discord ${
            isClosing ? "duration-[150ms]" : "duration-[160ms]"
          } ${slideTransformClass}`}
        >
          <div
            ref={dockShellRef}
            data-dock-main-panel=""
            className={`relative w-[380px] h-full flex ${isRight ? "flex-row-reverse" : "flex-row"} bg-[#1E1F22] border border-[#1F2023] rounded-[12px] overflow-hidden`}
          >
            <CategoryRail
              edge={layout.edge}
              selectedCategory={selectedCategory}
              counts={counts}
              onSelectCategory={(cat) => void handleSelectCategory(cat)}
              onAddClick={() => {
                setEditingItem(null);
                setAddEditOpen(true);
              }}
            />

            <div
              data-dock-main-panel=""
              className="flex-1 h-full bg-[#2B2D31] flex flex-col min-w-0 relative"
            >
              <DockHeader
                selectedCategory={selectedCategory}
                itemCount={counts[selectedCategory]}
                pinned={layout.pinned}
                edge={layout.edge}
                isRescanning={isRescanning}
                onTogglePin={() => void handleTogglePin()}
                onRescan={() => void handleRescan()}
                onToggleEdge={() => void handleToggleEdge()}
                onCollapse={() => void handleRequestCollapse()}
              />

              <SearchBar
                query={searchQuery}
                inputRef={searchInputRef}
                onChange={(val) => {
                  setSearchQuery(val);
                  setFocusedItemId(null);
                }}
              />

              <ShortcutList
                items={config.items}
                selectedCategory={selectedCategory}
                searchQuery={searchQuery}
                focusedItemId={focusedItemId}
                collapsedSections={collapsedSections}
                isDropHover={isDropHover}
                scrollContainerRef={listScrollRef}
                getIconUrl={getIconUrl}
                onRequestIcon={requestIcon}
                onLaunch={(item, admin) => void handleLaunch(item, admin)}
                onOpenContextMenu={(item, x, y) =>
                  setContextMenu({ item, x, y })
                }
                onReorderGroup={(cat, pin, ids) =>
                  void handleReorderGroup(cat, pin, ids)
                }
                onToggleSection={handleToggleSection}
                onAddClick={() => {
                  setEditingItem(null);
                  setAddEditOpen(true);
                }}
                onClearSearch={handleClearSearch}
                registerCardRef={registerCardRef}
              />

              <BottomControlBar
                expanded={layout.expanded && !isClosing}
                hasHotkeyWarning={hotkeyWarning !== null}
                onSystemTool={(tool) => void handleSystemTool(tool)}
                onOpenSettings={() => setSettingsOpen(true)}
              />

              <ToastContainer toasts={toasts} onDismiss={dismissToast} />
            </div>

            <AddEditModal
              isOpen={addEditOpen}
              editingItem={editingItem}
              defaultCategory={
                selectedCategory === "All" ? "Apps" : selectedCategory
              }
              onClose={handleCloseAddEdit}
              onSaveNew={handleSaveNewItem}
              onSaveEdit={handleSaveEditItem}
            />

            <SettingsModal
              isOpen={settingsOpen}
              dockExpanded={layout.expanded && !isClosing}
              config={config}
              monitors={monitors}
              hotkeyWarning={hotkeyWarning}
              isPortable={isPortable}
              isRescanning={isRescanning}
              missingIds={missingIds}
              onClose={handleCloseSettings}
              onRecordingChange={setHotkeyRecording}
              onSaveSettings={handleSaveSettings}
              onRescan={handleRescan}
              onRemoveMissingItem={handleRemoveMissingItem}
              onDismissMissing={handleDismissMissing}
              onResetDefaults={handleResetDefaults}
            />
          </div>
        </div>

        {contextMenu && (
          <ContextMenu
            item={contextMenu.item}
            x={contextMenu.x}
            y={contextMenu.y}
            canMoveUp={contextSubgroup.canMoveUp}
            canMoveDown={contextSubgroup.canMoveDown}
            onClose={handleCloseContextMenu}
            onLaunch={(item, admin) => void handleLaunch(item, admin)}
            onTogglePin={(item) => void handleToggleItemPin(item)}
            onEdit={(item) => {
              setEditingItem(item);
              setAddEditOpen(true);
            }}
            onOpenLocation={(item) => void handleOpenLocation(item)}
            onMoveCategory={(item, cat) => void handleMoveCategory(item, cat)}
            onMoveStep={(item, dir) => void handleMoveStep(item, dir)}
            onRemove={(item) => void handleRemoveItem(item)}
          />
        )}
      </div>
    </DockBoundsProvider>
  );

  if (inBrowserPreview) {
    return (
      <div className="w-full h-full bg-[#0E0F12]/90 relative overflow-hidden">
        <div
          className={`absolute top-3 ${isRight ? "right-0" : "left-0"}`}
        >
          {expandedContent}
        </div>
      </div>
    );
  }

  return expandedContent;
}
