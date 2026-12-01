use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::config::ConfigManager;
use crate::error::{AppError, AppResult};
use crate::models::{
    build_path_dismissal_key, build_target_dedup_key, normalize_path_key, Category, DockConfig,
    DockEdge, DockItem, EdgeHandleStyle, ItemSource, RescanResult,
};
use crate::scanner::{
    discover_live, generate_manual_id, merge_discovered_items, ScanOutput, WindowsScanHost,
};
use crate::win_shell::{self, is_non_file_uri, WinShell};
use crate::window_manager::{
    main_window, DragEndResult, MonitorDescriptor, WindowCoordinator, WindowLayoutState,
    EVENT_HOTKEY_WARNING,
};

#[derive(Debug, Clone, Serialize)]
pub struct InitialStatePayload {
    pub config: DockConfig,
    pub layout: WindowLayoutState,
    pub monitors: Vec<MonitorDescriptor>,
    pub hotkey_warning: Option<String>,
    pub is_portable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SystemToolKind {
    Taskmgr,
    Terminal,
    Lock,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewItemInput {
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub arguments: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: Category,
    #[serde(default)]
    pub custom_icon_path: Option<String>,
    #[serde(default)]
    pub run_as_admin: bool,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateItemInput {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub arguments: String,
    #[serde(default)]
    pub description: String,
    pub category: Category,
    #[serde(default)]
    pub custom_icon_path: Option<String>,
    #[serde(default)]
    pub run_as_admin: bool,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SettingsUpdate {
    pub edge: DockEdge,
    #[serde(default)]
    pub handle_style: EdgeHandleStyle,
    pub monitor_name: Option<String>,
    pub auto_collapse_on_launch: bool,
    pub auto_collapse_on_blur: bool,
    pub always_on_top: bool,
    pub start_with_windows: bool,
    pub global_hotkey: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateSettingsResult {
    pub config: DockConfig,
    pub layout: WindowLayoutState,
    pub hotkey_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RescanPayload {
    pub rescan: RescanResult,
    pub config: DockConfig,
}

#[derive(Debug, Clone, Serialize)]
pub struct DropPinResult {
    pub added: usize,
    pub skipped: usize,
    pub config: DockConfig,
}

#[derive(Debug, Clone, Serialize)]
pub struct LaunchItemResult {
    pub config: DockConfig,
    pub warning: Option<String>,
}

#[tauri::command]
pub fn get_initial_state(
    app: AppHandle,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<InitialStatePayload> {
    let config = config_mgr.snapshot();
    let layout = coord.current_layout_state(&app, &config_mgr)?;
    let monitors = crate::window_manager::list_monitors_info(&app)?;
    let hotkey_warning = coord.hotkey_warning();
    let is_portable = config_mgr.paths().is_portable;
    Ok(InitialStatePayload {
        config,
        layout,
        monitors,
        hotkey_warning,
        is_portable,
    })
}

#[tauri::command]
pub fn list_monitors(app: AppHandle) -> AppResult<Vec<MonitorDescriptor>> {
    crate::window_manager::list_monitors_info(&app)
}

#[tauri::command]
pub fn expand_dock(
    app: AppHandle,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<WindowLayoutState> {
    coord.expand_dock(&app, &config_mgr)
}

#[tauri::command]
pub fn request_collapse_dock(
    app: AppHandle,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<WindowLayoutState> {
    coord.request_collapse_dock(&app, &config_mgr)
}

#[tauri::command]
pub fn commit_collapse_window(
    app: AppHandle,
    epoch: u64,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<bool> {
    coord.commit_collapse_window(&app, &config_mgr, epoch)
}

#[tauri::command]
pub fn toggle_dock(
    app: AppHandle,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<WindowLayoutState> {
    coord.toggle_dock(&app, &config_mgr)
}

#[tauri::command]
pub fn set_pinned(
    app: AppHandle,
    pinned: bool,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<WindowLayoutState> {
    coord.set_pinned(&app, &config_mgr, pinned)
}

#[tauri::command]
pub fn set_edge(
    app: AppHandle,
    edge: DockEdge,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<WindowLayoutState> {
    config_mgr.update_and_save(|cfg| {
        cfg.edge = edge;
        Ok(())
    })?;
    coord.update_tray_edge_label(edge);
    coord.reapply_current_layout(&app, &config_mgr)
}

#[tauri::command]
pub fn set_selected_category(
    category: String,
    config_mgr: State<'_, ConfigManager>,
) -> AppResult<DockConfig> {
    apply_selected_category(&config_mgr, &category)
}

fn apply_selected_category(config_mgr: &ConfigManager, category: &str) -> AppResult<DockConfig> {
    let trimmed = category.trim();
    if !matches!(trimmed, "All" | "Games" | "Apps" | "Tools") {
        return Err(AppError::InvalidInput(format!(
            "Invalid category '{trimmed}'"
        )));
    }
    config_mgr.update_and_save(|cfg| {
        cfg.selected_category = trimmed.to_owned();
        Ok(cfg.clone())
    })
}

#[tauri::command]
pub fn start_handle_drag(
    app: AppHandle,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<()> {
    coord.start_handle_drag(&app, &config_mgr)
}

#[tauri::command]
pub fn end_handle_drag(
    app: AppHandle,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<DragEndResult> {
    coord.end_handle_drag(&app, &config_mgr)
}

#[tauri::command]
pub async fn launch_item(
    app: AppHandle,
    id: String,
    run_as_admin: Option<bool>,
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<LaunchItemResult> {
    let item = config_mgr
        .snapshot()
        .items
        .into_iter()
        .find(|i| i.id == id)
        .ok_or_else(|| AppError::NotFound(format!("Shortcut '{id}' not found")))?;

    let effective_admin = resolve_launch_elevation(&item, run_as_admin)?;
    let _uac_guard = if effective_admin {
        Some(coord.begin_dialog())
    } else {
        None
    };

    shell
        .launch_target(
            &item.path,
            &item.arguments,
            item.working_dir.as_deref(),
            effective_admin,
        )
        .await?;

    let (config, warning) = persist_launch_count_or_warn(&config_mgr, &id);

    if config.auto_collapse_on_launch && !coord.is_pinned() {
        let _ = coord.request_collapse_dock(&app, &config_mgr);
    }

    Ok(LaunchItemResult { config, warning })
}

fn resolve_launch_elevation(
    item: &DockItem,
    run_as_admin_override: Option<bool>,
) -> AppResult<bool> {
    let target_is_uri = is_non_file_uri(&item.path);
    if run_as_admin_override == Some(true) && target_is_uri {
        return Err(AppError::InvalidInput(
            "Administrator elevation is not supported for URI shortcuts".to_owned(),
        ));
    }
    let effective_admin = run_as_admin_override.unwrap_or(item.run_as_admin);
    if effective_admin && target_is_uri {
        tracing::warn!(
            id = %item.id,
            path = %item.path,
            "Ignoring legacy run_as_admin flag on URI shortcut and launching without elevation"
        );
        return Ok(false);
    }
    Ok(effective_admin)
}

fn persist_launch_count_or_warn(
    config_mgr: &ConfigManager,
    id: &str,
) -> (DockConfig, Option<String>) {
    match config_mgr.update_and_save(|cfg| {
        if let Some(target_item) = cfg.items.iter_mut().find(|i| i.id == id) {
            target_item.launch_count = target_item.launch_count.saturating_add(1);
        }
        Ok(cfg.clone())
    }) {
        Ok(updated_cfg) => (updated_cfg, None),
        Err(err) => {
            tracing::warn!(
                id = %id,
                error = %err,
                "Launched shortcut successfully, but failed to persist launch count"
            );
            (
                config_mgr.snapshot(),
                Some(format!(
                    "Shortcut launched, but failed to save launch count: {err}"
                )),
            )
        }
    }
}

#[tauri::command]
pub async fn launch_system_tool(
    tool: SystemToolKind,
    shell: State<'_, WinShell>,
) -> AppResult<()> {
    match tool {
        SystemToolKind::Taskmgr => {
            let taskmgr = win_shell::system_executable_path(r"System32\taskmgr.exe");
            shell.launch_target(&taskmgr, "", None, false).await
        }
        SystemToolKind::Terminal => {
            let wt_path = std::env::var_os("LOCALAPPDATA")
                .map(|dir| PathBuf::from(dir).join("Microsoft\\WindowsApps\\wt.exe"))
                .filter(|p| p.is_file());
            if let Some(wt) = wt_path {
                if shell
                    .launch_target(&wt.to_string_lossy(), "", None, false)
                    .await
                    .is_ok()
                {
                    return Ok(());
                }
            }
            let cmd = win_shell::system_executable_path(r"System32\cmd.exe");
            shell.launch_target(&cmd, "", None, false).await
        }
        SystemToolKind::Lock => win_shell::lock_workstation(),
    }
}

#[tauri::command]
pub async fn open_file_location(
    id: String,
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
) -> AppResult<()> {
    let item = config_mgr
        .snapshot()
        .items
        .into_iter()
        .find(|i| i.id == id)
        .ok_or_else(|| AppError::NotFound(format!("Shortcut '{id}' not found")))?;

    let Some(target) = item.file_location_target() else {
        return Err(AppError::NotFound(
            "No local executable path is recorded for this shortcut".to_owned(),
        ));
    };

    shell.open_file_location(target).await
}

#[tauri::command]
pub async fn get_item_icon(
    id: String,
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
) -> AppResult<Option<String>> {
    let item = config_mgr
        .snapshot()
        .items
        .into_iter()
        .find(|i| i.id == id);

    let Some(item) = item else {
        return Ok(None);
    };

    let lookup = item.icon_lookup_path().to_owned();
    shell
        .extract_icon_cached(&lookup, &config_mgr.paths().icon_cache_dir)
        .await
}

#[tauri::command]
pub fn add_item(
    input: NewItemInput,
    config_mgr: State<'_, ConfigManager>,
) -> AppResult<DockConfig> {
    let name = input.name.trim().to_owned();
    let path = input.path.trim().trim_matches('"').to_owned();
    if name.is_empty() {
        return Err(AppError::InvalidInput("Shortcut name is required".to_owned()));
    }
    if path.is_empty() {
        return Err(AppError::InvalidInput("Target path is required".to_owned()));
    }

    let item = DockItem {
        id: generate_manual_id(&path),
        name,
        path,
        arguments: input.arguments.trim().to_owned(),
        working_dir: None,
        description: input.description.trim().to_owned(),
        category: input.category,
        custom_icon_path: normalize_optional_string(input.custom_icon_path),
        icon_source_path: None,
        run_as_admin: input.run_as_admin,
        pinned: input.pinned,
        source: ItemSource::Manual,
        steam_app_id: None,
        launch_count: 0,
    };

    config_mgr.add_manual_item(item)
}

#[tauri::command]
pub fn update_item(
    input: UpdateItemInput,
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
) -> AppResult<DockConfig> {
    let (old_lookup, new_lookup, updated_cfg) = apply_item_update(&config_mgr, input)?;
    shell.invalidate_negative_cache_key(&old_lookup);
    shell.invalidate_negative_cache_key(&new_lookup);
    Ok(updated_cfg)
}

fn apply_item_update(
    config_mgr: &ConfigManager,
    input: UpdateItemInput,
) -> AppResult<(String, String, DockConfig)> {
    let name = input.name.trim().to_owned();
    let path = input.path.trim().trim_matches('"').to_owned();
    if name.is_empty() {
        return Err(AppError::InvalidInput("Shortcut name is required".to_owned()));
    }

    config_mgr.update_and_save(|cfg| {
        let Some(existing) = cfg.items.iter_mut().find(|i| i.id == input.id) else {
            return Err(AppError::NotFound(format!("Shortcut '{}' not found", input.id)));
        };

        let old_lookup = existing.icon_lookup_path().to_owned();
        existing.name = name;
        if existing.source != ItemSource::Steam {
            if path.is_empty() {
                return Err(AppError::InvalidInput("Target path is required".to_owned()));
            }
            if normalize_path_key(&existing.path) != normalize_path_key(&path) {
                existing.working_dir = None;
            }
            existing.path = path;
        }
        existing.arguments = input.arguments.trim().to_owned();
        existing.description = input.description.trim().to_owned();
        existing.category = input.category;
        existing.custom_icon_path = normalize_optional_string(input.custom_icon_path);
        existing.run_as_admin = input.run_as_admin;
        existing.pinned = input.pinned;
        let new_lookup = existing.icon_lookup_path().to_owned();
        Ok((old_lookup, new_lookup, cfg.clone()))
    })
}

#[tauri::command]
pub fn remove_item(id: String, config_mgr: State<'_, ConfigManager>) -> AppResult<DockConfig> {
    let removed = config_mgr.remove_item_and_dismiss(&id)?;
    if removed.is_none() {
        return Err(AppError::NotFound(format!("Shortcut '{id}' not found")));
    }
    Ok(config_mgr.snapshot())
}

#[tauri::command]
pub fn toggle_item_pin(id: String, config_mgr: State<'_, ConfigManager>) -> AppResult<DockConfig> {
    config_mgr.update_and_save(|cfg| {
        let Some(item) = cfg.items.iter_mut().find(|i| i.id == id) else {
            return Err(AppError::NotFound(format!("Shortcut '{id}' not found")));
        };
        item.pinned = !item.pinned;
        Ok(cfg.clone())
    })
}

#[tauri::command]
pub fn move_item_category(
    id: String,
    category: Category,
    config_mgr: State<'_, ConfigManager>,
) -> AppResult<DockConfig> {
    config_mgr.update_and_save(|cfg| {
        let Some(item) = cfg.items.iter_mut().find(|i| i.id == id) else {
            return Err(AppError::NotFound(format!("Shortcut '{id}' not found")));
        };
        item.category = category;
        Ok(cfg.clone())
    })
}

#[tauri::command]
pub fn reorder_items(
    category: Category,
    pinned: bool,
    ordered_ids: Vec<String>,
    config_mgr: State<'_, ConfigManager>,
) -> AppResult<DockConfig> {
    config_mgr.update_and_save(|cfg| {
        let matching_indices: Vec<usize> = cfg
            .items
            .iter()
            .enumerate()
            .filter(|(_, item)| item.category == category && item.pinned == pinned)
            .map(|(idx, _)| idx)
            .collect();

        if matching_indices.len() <= 1 {
            return Ok(cfg.clone());
        }

        let mut pool: HashMap<String, DockItem> = HashMap::new();
        let mut original_order = Vec::with_capacity(matching_indices.len());
        for &idx in &matching_indices {
            let item = cfg.items[idx].clone();
            original_order.push(item.id.clone());
            pool.insert(item.id.clone(), item);
        }

        let mut reordered = Vec::with_capacity(matching_indices.len());
        for wanted_id in ordered_ids {
            if let Some(item) = pool.remove(&wanted_id) {
                reordered.push(item);
            }
        }
        // Preserve any remaining matching items not included in `ordered_ids`.
        for orig_id in original_order {
            if let Some(item) = pool.remove(&orig_id) {
                reordered.push(item);
            }
        }

        for (slot, item) in matching_indices.into_iter().zip(reordered) {
            cfg.items[slot] = item;
        }

        Ok(cfg.clone())
    })
}

#[tauri::command]
pub async fn rescan_shortcuts(
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<RescanPayload> {
    let Some(_guard) = coord.try_begin_rescan() else {
        return Err(AppError::InvalidInput(
            "A system rescan is already in progress".to_owned(),
        ));
    };

    shell.clear_negative_cache();
    let scan = discover_live(&shell).await;
    let host = WindowsScanHost;

    let (rescan, config) = config_mgr.update_and_save(|cfg| {
        let rescan = merge_discovered_items(cfg, &scan, &host);
        Ok((rescan, cfg.clone()))
    })?;

    Ok(RescanPayload { rescan, config })
}

#[tauri::command]
pub async fn reset_to_defaults(
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<DockConfig> {
    let Some(_guard) = coord.try_begin_rescan() else {
        return Err(AppError::InvalidInput(
            "A system rescan is already in progress".to_owned(),
        ));
    };

    let scan = discover_live(&shell).await;
    reset_to_defaults_from_scan(&config_mgr, scan)
}

fn reset_to_defaults_from_scan(
    config_mgr: &ConfigManager,
    scan: ScanOutput,
) -> AppResult<DockConfig> {
    if let Some(warning) = scan.incomplete_warning() {
        return Err(AppError::Config(format!(
            "Reset aborted to protect your existing shortcuts: {warning}"
        )));
    }
    config_mgr.reset_to_discovered(scan.discovered)
}

#[tauri::command]
pub fn dismiss_missing_items(
    ids: Vec<String>,
    config_mgr: State<'_, ConfigManager>,
) -> AppResult<DockConfig> {
    let id_set: HashSet<String> = ids.into_iter().collect();
    if id_set.is_empty() {
        return Ok(config_mgr.snapshot());
    }

    config_mgr.update_and_save(|cfg| {
        let mut new_dismissals = Vec::new();
        cfg.items.retain(|item| {
            if id_set.contains(&item.id) {
                let key = item.dismissal_key();
                if !key.is_empty() {
                    new_dismissals.push(key);
                }
                false
            } else {
                true
            }
        });

        for key in new_dismissals {
            if !cfg.dismissed.iter().any(|existing| existing == &key) {
                cfg.dismissed.push(key);
            }
        }
        Ok(cfg.clone())
    })
}

#[tauri::command]
pub fn set_hotkey_suspended(
    app: AppHandle,
    suspended: bool,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<()> {
    let _settings_guard = coord.lock_settings();
    let was_suspended = coord.is_hotkey_suspended();
    if suspended == was_suspended {
        return Ok(());
    }

    let gs = app.global_shortcut();
    let active_hotkey = coord.registered_hotkey();

    if suspended {
        if let Some(hotkey) = active_hotkey.as_deref() {
            if let Err(err) = gs.unregister(hotkey) {
                tracing::warn!(hotkey = %hotkey, error = %err, "Failed to suspend global hotkey");
            }
        }
        coord.set_hotkey_suspended(true);
    } else {
        coord.set_hotkey_suspended(false);
        if let Some(hotkey) = active_hotkey.as_deref() {
            if let Err(err) = gs.register(hotkey) {
                let warning = format!(
                    "Global hotkey '{hotkey}' could not be restored ({err}). You can rebind it in Settings."
                );
                tracing::warn!(hotkey = %hotkey, error = %err, "Failed to restore suspended global hotkey");
                coord.set_hotkey_state(None, Some(warning.clone()));
                let _ = app.emit(EVENT_HOTKEY_WARNING, Some(warning));
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    settings: SettingsUpdate,
    config_mgr: State<'_, ConfigManager>,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<UpdateSettingsResult> {
    let _settings_guard = coord.lock_settings();
    let new_hotkey = settings.global_hotkey.trim().to_owned();
    if new_hotkey.is_empty() {
        return Err(AppError::Hotkey("Global hotkey cannot be empty".to_owned()));
    }

    let old_cfg = config_mgr.snapshot();
    let prev_registered = coord.registered_hotkey();
    let was_suspended = coord.is_hotkey_suspended();
    let need_rebind =
        new_hotkey != old_cfg.global_hotkey || prev_registered.as_deref() != Some(new_hotkey.as_str());
    let need_startup_change = settings.start_with_windows != old_cfg.start_with_windows;

    let gs = app.global_shortcut();
    let updated_cfg = apply_settings_with_rollback(
        need_rebind,
        need_startup_change,
        || {
            if !was_suspended {
                if let Some(prev) = prev_registered.as_deref() {
                    if let Err(err) = gs.unregister(prev) {
                        tracing::warn!(hotkey = %prev, error = %err, "Failed to unregister previous hotkey");
                    }
                }
            }
            if let Err(err) = gs.register(new_hotkey.as_str()) {
                if let Some(prev) = prev_registered.as_deref() {
                    if let Err(rb_err) = gs.register(prev) {
                        tracing::error!(
                            hotkey = %prev,
                            error = %rb_err,
                            "Failed to restore previous hotkey after registration error"
                        );
                        let warning = format!(
                            "Global hotkey '{prev}' could not be restored ({rb_err}). You can rebind it in Settings."
                        );
                        coord.set_hotkey_suspended(false);
                        coord.set_hotkey_state(None, Some(warning.clone()));
                        let _ = app.emit(EVENT_HOTKEY_WARNING, Some(warning));
                    } else {
                        coord.set_hotkey_suspended(false);
                    }
                } else {
                    coord.set_hotkey_suspended(false);
                }
                return Err(AppError::Hotkey(format!(
                    "Failed to register global shortcut '{new_hotkey}': {err}"
                )));
            }
            Ok(())
        },
        || {
            let _ = gs.unregister(new_hotkey.as_str());
            if let Some(prev) = prev_registered.as_deref() {
                if let Err(err) = gs.register(prev) {
                    let warning = format!(
                        "Global hotkey '{prev}' could not be restored ({err}). You can rebind it in Settings."
                    );
                    coord.set_hotkey_suspended(false);
                    coord.set_hotkey_state(None, Some(warning.clone()));
                    let _ = app.emit(EVENT_HOTKEY_WARNING, Some(warning));
                    return Err(AppError::Hotkey(format!(
                        "Failed to restore hotkey '{prev}': {err}"
                    )));
                }
            }
            coord.set_hotkey_suspended(false);
            Ok(())
        },
        || win_shell::set_start_with_windows(settings.start_with_windows),
        || win_shell::set_start_with_windows(old_cfg.start_with_windows),
        || {
            config_mgr.update_and_save(|cfg| {
                cfg.edge = settings.edge;
                cfg.handle_style = settings.handle_style;
                cfg.monitor_name = normalize_optional_string(settings.monitor_name.clone());
                cfg.auto_collapse_on_launch = settings.auto_collapse_on_launch;
                cfg.auto_collapse_on_blur = settings.auto_collapse_on_blur;
                cfg.always_on_top = settings.always_on_top;
                cfg.start_with_windows = settings.start_with_windows;
                cfg.global_hotkey = new_hotkey.clone();
                Ok(cfg.clone())
            })
        },
    )?;

    coord.set_hotkey_suspended(false);
    if need_rebind {
        coord.set_hotkey_state(Some(new_hotkey), None);
        let _ = app.emit(EVENT_HOTKEY_WARNING, Option::<String>::None);
    } else if was_suspended {
        if let Some(prev) = prev_registered.as_deref() {
            if let Err(err) = gs.register(prev) {
                let warning = format!(
                    "Global hotkey '{prev}' could not be restored ({err}). You can rebind it in Settings."
                );
                coord.set_hotkey_state(None, Some(warning.clone()));
                let _ = app.emit(EVENT_HOTKEY_WARNING, Some(warning));
            }
        }
    }

    coord.update_tray_edge_label(updated_cfg.edge);

    let layout = coord.reapply_current_layout(&app, &config_mgr)?;
    let hotkey_warning = coord.hotkey_warning();

    Ok(UpdateSettingsResult {
        config: updated_cfg,
        layout,
        hotkey_warning,
    })
}

fn apply_settings_with_rollback<FHotkey, FHotkeyRollback, FStartup, FStartupRollback, FSave, T>(
    need_rebind: bool,
    need_startup_change: bool,
    apply_hotkey: FHotkey,
    rollback_hotkey: FHotkeyRollback,
    apply_startup: FStartup,
    rollback_startup: FStartupRollback,
    save_config: FSave,
) -> AppResult<T>
where
    FHotkey: FnOnce() -> AppResult<()>,
    FHotkeyRollback: FnOnce() -> AppResult<()>,
    FStartup: FnOnce() -> AppResult<()>,
    FStartupRollback: FnOnce() -> AppResult<()>,
    FSave: FnOnce() -> AppResult<T>,
{
    if need_rebind {
        apply_hotkey()?;
    }

    if need_startup_change {
        if let Err(err) = apply_startup() {
            let mut rollback_errs = Vec::new();
            if need_rebind {
                if let Err(rb_err) = rollback_hotkey() {
                    tracing::error!(error = %rb_err, "Failed to roll back global hotkey after startup failure");
                    rollback_errs.push(format!("hotkey rollback failed: {rb_err}"));
                }
            }
            return Err(attach_rollback_errors(err, &rollback_errs));
        }
    }

    match save_config() {
        Ok(val) => Ok(val),
        Err(err) => {
            let mut rollback_errs = Vec::new();
            if need_startup_change {
                if let Err(rb_err) = rollback_startup() {
                    tracing::error!(error = %rb_err, "Failed to roll back startup setting after save failure");
                    rollback_errs.push(format!("startup rollback failed: {rb_err}"));
                }
            }
            if need_rebind {
                if let Err(rb_err) = rollback_hotkey() {
                    tracing::error!(error = %rb_err, "Failed to roll back global hotkey after save failure");
                    rollback_errs.push(format!("hotkey rollback failed: {rb_err}"));
                }
            }
            Err(attach_rollback_errors(err, &rollback_errs))
        }
    }
}

fn attach_rollback_errors(err: AppError, rollback_errs: &[String]) -> AppError {
    if rollback_errs.is_empty() {
        return err;
    }
    let suffix = rollback_errs.join("; ");
    match err {
        AppError::Io(io_err) => AppError::Config(format!("{io_err} ({suffix})")),
        AppError::Json(json_err) => AppError::Config(format!("{json_err} ({suffix})")),
        AppError::Config(msg) => AppError::Config(format!("{msg} ({suffix})")),
        AppError::Shell(msg) => AppError::Shell(format!("{msg} ({suffix})")),
        AppError::Hotkey(msg) => AppError::Hotkey(format!("{msg} ({suffix})")),
        other => AppError::Config(format!("{other} ({suffix})")),
    }
}

#[tauri::command]
pub async fn pick_executable_file(
    app: AppHandle,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<Option<String>> {
    let _dialog_guard = coord.begin_dialog();
    let window = main_window(&app)?;

    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Select Program or Shortcut")
            .add_filter("Programs & Shortcuts", &["exe", "lnk", "bat", "cmd", "msc"])
            .add_filter("All Files", &["*"])
            .set_parent(&window)
            .blocking_pick_file()
    })
    .await
    .map_err(|err| AppError::Dialog(format!("File dialog task failed: {err}")))?;

    match picked {
        Some(file_path) => {
            let path = file_path
                .into_path()
                .map_err(|err| AppError::Dialog(format!("Invalid selected file path: {err}")))?;
            Ok(Some(path.to_string_lossy().into_owned()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn pick_icon_file(
    app: AppHandle,
    coord: State<'_, WindowCoordinator>,
) -> AppResult<Option<String>> {
    let _dialog_guard = coord.begin_dialog();
    let window = main_window(&app)?;

    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Select Custom Icon")
            .add_filter("Icons & Executables", &["png", "ico", "exe", "dll"])
            .add_filter("All Files", &["*"])
            .set_parent(&window)
            .blocking_pick_file()
    })
    .await
    .map_err(|err| AppError::Dialog(format!("Icon dialog task failed: {err}")))?;

    match picked {
        Some(file_path) => {
            let path = file_path
                .into_path()
                .map_err(|err| AppError::Dialog(format!("Invalid selected icon path: {err}")))?;
            Ok(Some(path.to_string_lossy().into_owned()))
        }
        None => Ok(None),
    }
}

const ALLOWED_DROP_EXTENSIONS: &[&str] = &["exe", "lnk", "bat", "cmd", "msc"];

fn is_allowed_drop_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| {
                ALLOWED_DROP_EXTENSIONS
                    .iter()
                    .any(|allowed| ext.eq_ignore_ascii_case(allowed))
            })
}

#[tauri::command]
pub async fn pin_dropped_files(
    paths: Vec<String>,
    category: Category,
    config_mgr: State<'_, ConfigManager>,
    shell: State<'_, WinShell>,
) -> AppResult<DropPinResult> {
    let mut prepared: Vec<DockItem> = Vec::new();
    let mut skipped = 0_usize;

    for raw in paths {
        let trimmed = raw.trim().trim_matches('"');
        if trimmed.is_empty() || is_non_file_uri(trimmed) {
            skipped += 1;
            continue;
        }
        let path = Path::new(trimmed);
        if !is_allowed_drop_file(path) {
            skipped += 1;
            continue;
        }

        let display_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Shortcut")
            .to_owned();

        let is_lnk = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk"));

        let (final_target, args, working_dir, desc) = if is_lnk {
            match shell.resolve_lnk(path.to_path_buf()).await {
                Ok(Some(resolved)) => {
                    let target_path = resolved.target_path.trim().trim_matches('"').to_owned();
                    if target_path.is_empty()
                        || (!is_non_file_uri(&target_path) && !Path::new(&target_path).exists())
                    {
                        skipped += 1;
                        continue;
                    }
                    (
                        target_path,
                        resolved.arguments,
                        resolved.working_dir,
                        resolved.description,
                    )
                }
                _ => {
                    skipped += 1;
                    continue;
                }
            }
        } else {
            (trimmed.to_owned(), String::new(), None, String::new())
        };

        let target_key = build_target_dedup_key(&canonicalize_or_norm(&final_target), &args);
        if prepared.iter().any(|item| {
            build_target_dedup_key(&canonicalize_or_norm(&item.path), &item.arguments) == target_key
        }) {
            skipped += 1;
            continue;
        }

        prepared.push(DockItem {
            id: generate_manual_id(&target_key),
            name: display_name,
            path: final_target,
            arguments: args,
            working_dir,
            description: desc,
            category,
            custom_icon_path: None,
            icon_source_path: None,
            run_as_admin: false,
            pinned: true,
            source: ItemSource::Manual,
            steam_app_id: None,
            launch_count: 0,
        });
    }

    let (added, final_skipped, config) =
        config_mgr.update_and_save(|cfg| Ok(merge_dropped_items(cfg, prepared, skipped)))?;

    Ok(DropPinResult {
        added,
        skipped: final_skipped,
        config,
    })
}

fn merge_dropped_items(
    cfg: &mut DockConfig,
    prepared: Vec<DockItem>,
    initial_skipped: usize,
) -> (usize, usize, DockConfig) {
    let mut existing_keys: HashSet<String> = cfg
        .items
        .iter()
        .map(|i| build_target_dedup_key(&canonicalize_or_norm(&i.path), &i.arguments))
        .collect();

    let mut added_count = 0_usize;
    let mut local_skipped = initial_skipped;

    for item in prepared {
        let path_key = canonicalize_or_norm(&item.path);
        let dedup_key = build_target_dedup_key(&path_key, &item.arguments);
        let norm_key = normalize_path_key(&item.path);
        let item_dismissal_key = item.dismissal_key();
        let canon_dismissal_key = build_path_dismissal_key(&path_key, &item.arguments);
        let norm_dismissal_key = build_path_dismissal_key(&norm_key, &item.arguments);
        if !existing_keys.insert(dedup_key.clone()) {
            local_skipped += 1;
            continue;
        }
        cfg.dismissed.retain(|d| {
            if d.contains('\0') {
                d != &item_dismissal_key
                    && d != &canon_dismissal_key
                    && d != &norm_dismissal_key
            } else {
                d != &path_key && d != &norm_key
            }
        });
        cfg.items.push(item);
        added_count += 1;
    }

    (added_count, local_skipped, cfg.clone())
}

fn canonicalize_or_norm(raw: &str) -> String {
    if is_non_file_uri(raw) {
        return normalize_path_key(raw);
    }
    let path = win_shell::strip_verbatim_prefix(Path::new(raw.trim().trim_matches('"')));
    let resolved = std::fs::canonicalize(&path).unwrap_or(path);
    let clean = win_shell::strip_verbatim_prefix(&resolved);
    normalize_path_key(&clean.to_string_lossy())
}

fn normalize_optional_string(opt: Option<String>) -> Option<String> {
    opt.and_then(|s| {
        let trimmed = s.trim().trim_matches('"').to_owned();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppPaths;
    use std::sync::atomic::{AtomicU64, Ordering};

    static CMD_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn make_temp_dir(label: &str) -> AppResult<PathBuf> {
        let seq = CMD_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "harbor_cmd_test_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    #[test]
    fn post_launch_save_failure_returns_warning_and_preserves_auto_collapse_flag() -> AppResult<()>
    {
        use std::os::windows::fs::OpenOptionsExt;

        let root = make_temp_dir("launch_warn")?;
        let exe_dir = root.join("app");
        std::fs::create_dir_all(&exe_dir)?;
        std::fs::write(exe_dir.join("portable.flag"), b"")?;

        let paths = AppPaths::resolve_from(&exe_dir, None)?;
        let (manager, _) = ConfigManager::load_or_init(paths.clone())?;
        manager.add_manual_item(DockItem {
            id: "item-1".to_owned(),
            name: "Notepad".to_owned(),
            path: "C:\\Windows\\System32\\notepad.exe".to_owned(),
            arguments: String::new(),
            working_dir: None,
            description: String::new(),
            category: Category::Tools,
            custom_icon_path: None,
            icon_source_path: None,
            run_as_admin: false,
            pinned: false,
            source: ItemSource::Manual,
            steam_app_id: None,
            launch_count: 0,
        })?;

        let lock_handle = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&paths.config_path)?;

        let (cfg, warning) = persist_launch_count_or_warn(&manager, "item-1");
        drop(lock_handle);

        assert!(warning.is_some());
        assert!(cfg.auto_collapse_on_launch);
        assert_eq!(cfg.items[0].launch_count, 0);

        let _ = std::fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn merge_dropped_items_distinguishes_same_exe_with_different_arguments() {
        let mut cfg = DockConfig::default();
        let make_drop = |id: &str, args: &str| DockItem {
            id: id.to_owned(),
            name: format!("Edge {args}"),
            path: "C:\\Program Files\\Edge\\msedge.exe".to_owned(),
            arguments: args.to_owned(),
            working_dir: None,
            description: String::new(),
            category: Category::Apps,
            custom_icon_path: None,
            icon_source_path: None,
            run_as_admin: false,
            pinned: true,
            source: ItemSource::Manual,
            steam_app_id: None,
            launch_count: 0,
        };

        let (added, skipped, _) = merge_dropped_items(
            &mut cfg,
            vec![
                make_drop("d1", "--profile-directory=\"Profile 1\""),
                make_drop("d2", "--profile-directory=\"Profile 2\""),
                make_drop("d3", "  --profile-directory=\"Profile 1\"  "),
            ],
            0,
        );
        assert_eq!(added, 2);
        assert_eq!(skipped, 1);
        assert_eq!(cfg.items.len(), 2);
        assert_ne!(cfg.items[0].id, cfg.items[1].id);
    }

    #[test]
    fn reset_to_defaults_aborts_without_wiping_items_on_incomplete_scan() -> AppResult<()> {
        let root = make_temp_dir("reset_incomplete")?;
        let exe_dir = root.join("app");
        std::fs::create_dir_all(&exe_dir)?;
        std::fs::write(exe_dir.join("portable.flag"), b"")?;

        let paths = AppPaths::resolve_from(&exe_dir, None)?;
        let (manager, _) = ConfigManager::load_or_init(paths)?;
        let item = DockItem {
            id: "saved-1".to_owned(),
            name: "Saved App".to_owned(),
            path: "C:\\Apps\\saved.exe".to_owned(),
            arguments: String::new(),
            working_dir: None,
            description: String::new(),
            category: Category::Apps,
            custom_icon_path: None,
            icon_source_path: None,
            run_as_admin: false,
            pinned: true,
            source: ItemSource::Manual,
            steam_app_id: None,
            launch_count: 2,
        };
        manager.add_manual_item(item.clone())?;
        manager.update_and_save(|cfg| {
            cfg.dismissed.push("c:\\apps\\dismissed.exe".to_owned());
            Ok(())
        })?;

        let incomplete_scan = ScanOutput {
            discovered: Vec::new(),
            steam_root_available: false,
            unavailable_steam_roots: Vec::new(),
            failed_scan_paths: vec![PathBuf::from("C:\\ProgramData\\Microsoft\\Windows\\Start Menu")],
            steam_vdf_failed: false,
            steam_incomplete_roots: Vec::new(),
        };

        let res = reset_to_defaults_from_scan(&manager, incomplete_scan);
        assert!(res.is_err());

        let snap = manager.snapshot();
        assert_eq!(snap.items, vec![item]);
        assert_eq!(snap.dismissed, vec!["c:\\apps\\dismissed.exe".to_owned()]);

        let _ = std::fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn settings_update_rolls_back_hotkey_and_startup_on_failure() {
        use std::cell::{Cell, RefCell};

        let live_hotkey = RefCell::new("Alt+Shift+Space".to_owned());
        let live_startup = Cell::new(false);

        // 1. Startup change fails after hotkey rebind -> hotkey must roll back, original error preserved.
        let err1 = match apply_settings_with_rollback::<_, _, _, _, _, ()>(
            true,
            true,
            || {
                *live_hotkey.borrow_mut() = "Ctrl+Alt+H".to_owned();
                Ok(())
            },
            || {
                *live_hotkey.borrow_mut() = "Alt+Shift+Space".to_owned();
                Ok(())
            },
            || Err(AppError::Shell("Registry access denied".to_owned())),
            || {
                live_startup.set(false);
                Ok(())
            },
            || Ok(()),
        ) {
            Ok(()) => panic!("expected startup error"),
            Err(e) => e,
        };
        assert_eq!(*live_hotkey.borrow(), "Alt+Shift+Space");
        assert!(!live_startup.get());
        assert!(err1.to_string().contains("Registry access denied"));

        // 2. Save fails after both hotkey and startup succeeded -> both must roll back.
        let err2 = match apply_settings_with_rollback::<_, _, _, _, _, ()>(
            true,
            true,
            || {
                *live_hotkey.borrow_mut() = "Ctrl+Alt+H".to_owned();
                Ok(())
            },
            || {
                *live_hotkey.borrow_mut() = "Alt+Shift+Space".to_owned();
                Ok(())
            },
            || {
                live_startup.set(true);
                Ok(())
            },
            || {
                live_startup.set(false);
                Ok(())
            },
            || Err(AppError::Config("Disk full".to_owned())),
        ) {
            Ok(()) => panic!("expected config save error"),
            Err(e) => e,
        };
        assert_eq!(*live_hotkey.borrow(), "Alt+Shift+Space");
        assert!(!live_startup.get());
        assert!(err2.to_string().contains("Disk full"));

        // 3. Rollback failure is reported while preserving the original error.
        let err3 = match apply_settings_with_rollback::<_, _, _, _, _, ()>(
            true,
            true,
            || Ok(()),
            || Err(AppError::Hotkey("restore failed".to_owned())),
            || Ok(()),
            || Ok(()),
            || Err(AppError::Config("Save failed".to_owned())),
        ) {
            Ok(()) => panic!("expected config save error"),
            Err(e) => e,
        };
        let msg3 = err3.to_string();
        assert!(msg3.contains("Save failed"));
        assert!(msg3.contains("hotkey rollback failed"));
    }

    #[test]
    fn update_item_clears_stale_working_dir_on_path_change_and_rejects_invalid_category(
    ) -> AppResult<()> {
        let root = make_temp_dir("cmd_validation")?;
        let exe_dir = root.join("app");
        std::fs::create_dir_all(&exe_dir)?;
        std::fs::write(exe_dir.join("portable.flag"), b"")?;

        let paths = AppPaths::resolve_from(&exe_dir, None)?;
        let (manager, _) = ConfigManager::load_or_init(paths)?;

        // Invalid category is rejected.
        assert!(apply_selected_category(&manager, "Bogus").is_err());
        let valid = apply_selected_category(&manager, "Tools")?;
        assert_eq!(valid.selected_category, "Tools");

        // Update item changing path clears old working_dir.
        manager.add_manual_item(DockItem {
            id: "lnk-1".to_owned(),
            name: "Old App".to_owned(),
            path: r"C:\Apps\Old\old.exe".to_owned(),
            arguments: String::new(),
            working_dir: Some(r"C:\Apps\Old".to_owned()),
            description: String::new(),
            category: Category::Apps,
            custom_icon_path: None,
            icon_source_path: None,
            run_as_admin: false,
            pinned: false,
            source: ItemSource::StartMenu,
            steam_app_id: None,
            launch_count: 0,
        })?;

        let (_, _, updated) = apply_item_update(
            &manager,
            UpdateItemInput {
                id: "lnk-1".to_owned(),
                name: "New App".to_owned(),
                path: r"C:\Apps\New\new.exe".to_owned(),
                arguments: String::new(),
                description: String::new(),
                category: Category::Apps,
                custom_icon_path: None,
                run_as_admin: false,
                pinned: false,
            },
        )?;
        assert_eq!(updated.items[0].working_dir, None);

        // Allowed drop filter accepts only executable/shortcut files.
        let txt_file = root.join("notes.txt");
        let exe_file = root.join("tool.EXE");
        std::fs::write(&txt_file, b"hi")?;
        std::fs::write(&exe_file, b"exe")?;
        assert!(!is_allowed_drop_file(&root));
        assert!(!is_allowed_drop_file(&txt_file));
        assert!(is_allowed_drop_file(&exe_file));

        let _ = std::fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn resolve_launch_elevation_allows_legacy_uri_normal_launch_but_rejects_explicit_override() {
        let make_item = |path: &str, run_as_admin: bool, source: ItemSource| DockItem {
            id: "u1".to_owned(),
            name: "Shortcut".to_owned(),
            path: path.to_owned(),
            arguments: String::new(),
            working_dir: None,
            description: String::new(),
            category: Category::Tools,
            custom_icon_path: None,
            icon_source_path: None,
            run_as_admin,
            pinned: false,
            source,
            steam_app_id: None,
            launch_count: 0,
        };

        for (path, source) in [
            ("ms-settings:", ItemSource::System),
            ("shell:RecycleBinFolder", ItemSource::System),
            ("steam://rungameid/730", ItemSource::Steam),
        ] {
            let legacy = make_item(path, true, source);
            assert_eq!(resolve_launch_elevation(&legacy, None).ok(), Some(false));
            assert!(resolve_launch_elevation(&legacy, Some(true)).is_err());
            assert_eq!(
                resolve_launch_elevation(&legacy, Some(false)).ok(),
                Some(false)
            );
        }

        let exe = make_item(r"C:\Windows\System32\notepad.exe", true, ItemSource::Manual);
        assert_eq!(resolve_launch_elevation(&exe, None).ok(), Some(true));
        assert_eq!(resolve_launch_elevation(&exe, Some(true)).ok(), Some(true));
        assert_eq!(resolve_launch_elevation(&exe, Some(false)).ok(), Some(false));
    }
}
