// turtle-shell: the controls inside blurred popups (quick settings, the
// calendar and notifications, menus, dialogs, switchers, OSDs), translucent
// so the blur shows through: the "Override background" styles of Blur my
// Shell (https://github.com/aunetx/blur-my-shell, GPL-3.0,
// src/styles/popup/{base,dark,menu-items}.css), dark style, without their
// .bms-popup-background-dark scope (js/ui/turtle/blur.js loads them only
// with blur on). Left out: the popups' own background and border (from the
// settings, blur.js), the OSDs' corner radius, and the on-screen keyboard
// (not blurred here). The screenshot UI's panel controls are turtle-shell's
// own, in the same style.

export const POPUP_CSS = `
/* blur-my-shell: base.css */
.popup-menu-content,
.popup-sub-menu,
.candidate-popup-content,
.quick-settings,
.quick-toggle-menu,
.message,
.osd-window,
.resize-popup,
.switcher-list,
.workspace-switcher,
.modal-dialog,
.run-dialog,
.clipboard-dialog {
    color: rgba(255, 255, 255, 0.9);
}
.quick-toggle-menu {
    background: rgba(255, 255, 255, 0.08) !important;
    border-color: rgba(255, 255, 255, 0.06);
}
/* turtle-shell: a top bar control's dropdown shows its quick settings menu
   without the card (js/ui/turtle/controls/views.js ControlPopupMenu) */
.turtle-control-popup .quick-toggle-menu {
    background: transparent !important;
    border-color: transparent;
    box-shadow: none;
}
.unlock-dialog .message {
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.message-list .message {
    background: rgba(255, 255, 255, 0.07) !important;
    border-color: rgba(255, 255, 255, 0.05);
}
.message-list .message:hover {
    background: rgba(255, 255, 255, 0.12) !important;
}
.message-list .message:focus,
.message-list .message:active {
    background: rgba(255, 255, 255, 0.15) !important;
}
StScrollBar StBin#trough {
    background-color: transparent;
}
StScrollBar > .vhandle,
StScrollBar > .hhandle {
    background-color: rgba(255, 255, 255, 0.28);
    border-color: transparent;
}
StScrollBar > .vhandle:hover,
StScrollBar > .hhandle:hover {
    background-color: rgba(255, 255, 255, 0.38);
}
StScrollBar > .vhandle:active,
StScrollBar > .hhandle:active {
    background-color: rgba(255, 255, 255, 0.46);
}
.osd-window .level {
    -barlevel-background-color: rgba(255, 255, 255, 0.14);
    -barlevel-active-background-color: #ffffff;
    -barlevel-overdrive-color: #f66151;
}
.switcher-list .item-box:focus,
.switcher-list .item-box:selected {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
/* turtle-shell: the app whose windows are listed below it (Super+\`, or
   Down in the app switcher) */
.switcher-list .item-box:highlighted {
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.popup-sub-menu {
    background: transparent !important;
    border-color: transparent;
    border-radius: 0 0 13px 13px;
}
.popup-sub-menu > StBoxLayout {
    background-color: rgba(255, 255, 255, 0.11) !important;
    border-radius: 0 0 13px 13px;
}
.popup-sub-menu .popup-menu-item {
    background-color: transparent !important;
    border-color: transparent;
    border-radius: 0;
    box-shadow: none;
}
.popup-sub-menu .popup-menu-item:insensitive {
    background-color: transparent !important;
}
.popup-sub-menu .popup-menu-section {
    border-radius: 0 0 12px 12px;
}
.popup-sub-menu .popup-menu-item:last-child,
.popup-sub-menu .popup-menu-section .popup-menu-item:last-child,
.popup-sub-menu .popup-menu-section:last-child .popup-menu-item:last-child {
    border-radius: 0 0 12px 12px;
}
/* blur-my-shell: dark.css */
.message:second-in-stack {
    background: rgba(255, 255, 255, 0.05) !important;
}
.message:lower-in-stack {
    background: rgba(255, 255, 255, 0.02) !important;
}
.message-media-control {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: transparent;
}
.message-media-control:hover,
.message-expand-button:hover,
.switcher-list .item-box:hover {
    background-color: rgba(255, 255, 255, 0.15) !important;
}
.message-media-control:active,
.message-expand-button:active,
.switcher-list .item-box:active {
    background-color: rgba(255, 255, 255, 0.3) !important;
}
.message-media-control:focus,
.message-media-control:checked,
.message-expand-button:focus,
.message-expand-button:checked {
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.message-media-control:insensitive {
    color: rgba(255, 255, 255, 0.5) !important;
}
.message .message-header,
.message .message-header .message-header-content .event-time,
.message .message-header .message-header-content .message-source-title {
    color: rgba(255, 255, 255, 0.68);
}
.message .message-box .message-content .message-title {
    color: rgba(255, 255, 255, 0.9);
}
.message .message-header .message-source-icon {
    color: rgba(255, 255, 255, 0.68);
}
.notification-button,
.message .message-header .message-expand-button,
.message .message-header .message-close-button,
.message-notification-group .message-collapse-button,
.message-list-controls .message-list-clear-button,
.modal-dialog .button,
.modal-dialog .modal-dialog-button-box .modal-dialog-button,
.quick-toggle,
.quick-settings .icon-button,
.quick-settings-system-item .button,
.quick-settings-system-item .icon-button,
.quick-settings-system-item .power-item {
    color: rgba(255, 255, 255, 0.9);
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.notification-button:hover,
.message .message-header .message-close-button:hover,
.message .message-header .message-expand-button:hover,
.message-notification-group .message-collapse-button:hover,
.message-list-controls .message-list-clear-button:hover,
.message-list-controls .message-list-clear-button:focus,
.modal-dialog .button:hover,
.modal-dialog .button:focus,
.modal-dialog .modal-dialog-button-box .modal-dialog-button:hover,
.modal-dialog .modal-dialog-button-box .modal-dialog-button:focus,
.quick-toggle:hover,
.quick-toggle:focus,
.quick-settings .icon-button:hover,
.quick-settings .icon-button:focus,
.quick-settings-system-item .button:hover,
.quick-settings-system-item .button:focus,
.quick-settings-system-item .icon-button:hover,
.quick-settings-system-item .icon-button:focus,
.quick-settings-system-item .power-item:hover,
.quick-settings-system-item .power-item:focus {
    background-color: rgba(255, 255, 255, 0.15) !important;
}
.message-list-controls .message-list-clear-button:focus,
.modal-dialog .button:focus,
.modal-dialog .modal-dialog-button-box .modal-dialog-button:focus,
.quick-toggle:focus,
.quick-settings .icon-button:focus,
.quick-settings-system-item .button:focus,
.quick-settings-system-item .icon-button:focus,
.quick-settings-system-item .power-item:focus {
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.notification-button:active,
.message .message-header .message-expand-button:active,
.message .message-header .message-close-button:active,
.message-notification-group .message-collapse-button:active,
.message-list-controls .message-list-clear-button:active,
.modal-dialog .button:active,
.modal-dialog .button:checked,
.modal-dialog .modal-dialog-button-box .modal-dialog-button:active,
.modal-dialog .modal-dialog-button-box .modal-dialog-button:checked,
.quick-toggle:active,
.quick-settings .icon-button:active,
.quick-settings-system-item .icon-button:active,
.quick-settings-system-item .button:active,
.quick-settings-system-item .power-item:active {
    background-color: rgba(255, 255, 255, 0.3) !important;
}
.notification-button:insensitive,
.message-list-controls .message-list-clear-button:insensitive,
.modal-dialog .button:insensitive,
.modal-dialog .modal-dialog-button-box .modal-dialog-button:insensitive {
    color: rgba(255, 255, 255, 0.35) !important;
    background-color: rgba(255, 255, 255, 0.05) !important;
}
.quick-toggle {
    border-color: rgba(255, 255, 255, 0.08);
}
.quick-toggle-has-menu .quick-toggle-menu-button {
    color: rgba(255, 255, 255, 0.9);
    background-color: rgba(255, 255, 255, 0.14) !important;
    border-color: rgba(255, 255, 255, 0.1);
}
.quick-toggle-has-menu .quick-toggle-menu-button:hover {
    background-color: rgba(255, 255, 255, 0.19) !important;
}
.quick-toggle-has-menu .quick-toggle-menu-button:active {
    background-color: rgba(255, 255, 255, 0.34) !important;
}
.calendar {
    color: rgba(255, 255, 255, 0.9);
    background-color: transparent;
    border-color: transparent;
    box-shadow: none;
}
.datemenu-today-button {
    background-color: transparent !important;
    box-shadow: none;
}
.datemenu-today-button:hover,
.datemenu-today-button:focus {
    background-color: rgba(255, 255, 255, 0.15) !important;
}
.datemenu-today-button:focus {
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.datemenu-today-button:active,
.datemenu-today-button:checked {
    background-color: rgba(255, 255, 255, 0.3) !important;
}
.datemenu-today-button StLabel,
.datemenu-today-button .date-label {
    color: rgba(255, 255, 255, 0.9) !important;
}
.datemenu-today-button .day-label {
    color: rgba(255, 255, 255, 0.68) !important;
}
.events-button,
.world-clocks-button,
.weather-button {
    background-color: rgba(255, 255, 255, 0.07) !important;
    border-color: rgba(255, 255, 255, 0.05);
}
.events-button:hover,
.world-clocks-button:hover,
.weather-button:hover {
    background-color: rgba(255, 255, 255, 0.12) !important;
}
.events-button:focus,
.world-clocks-button:focus,
.weather-button:focus {
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.events-button:active,
.world-clocks-button:active,
.weather-button:active,
.events-button:focus,
.world-clocks-button:focus,
.weather-button:focus {
    background-color: rgba(255, 255, 255, 0.15) !important;
}
.world-clocks-button .world-clocks-header.no-world-clocks,
.weather-button .weather-box .weather-header-box .weather-header.no-location {
    color: rgba(255, 255, 255, 0.9);
}
.events-button .events-box .events-title,
.events-box .events-list .event-box .event-time,
.events-button .events-box .events-list .event-placeholder,
.world-clocks-button .world-clocks-header,
.world-clocks-button .world-clocks-grid .world-clocks-timezone,
.weather-button .weather-box .weather-header-box .weather-header {
    color: rgba(255, 255, 255, 0.68);
}
.calendar .calendar-month-header .calendar-month-label,
.calendar .calendar-month-header .pager-button {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: transparent !important;
    box-shadow: none;
}
.calendar .calendar-day-heading,
.calendar .calendar-day {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: transparent !important;
    box-shadow: none;
}
.calendar .calendar-day-heading {
    color: rgba(255, 255, 255, 0.68) !important;
}
.calendar .calendar-day.calendar-weekend {
    color: rgba(255, 255, 255, 0.68) !important;
}
.calendar .calendar-day.calendar-other-month,
.calendar .calendar-day.calendar-other-month.calendar-weekend {
    color: rgba(255, 255, 255, 0.5) !important;
}
.calendar-day.calendar-today {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: #3584e4 !important;
    color: -st-accent-fg-color !important;
    background-color: -st-accent-color !important;
}
.calendar .calendar-day:hover,
.calendar .calendar-month-header .pager-button:hover {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
.calendar .calendar-day:focus,
.calendar .calendar-day-heading:focus,
.calendar .calendar-month-header .calendar-month-label:focus,
.calendar .calendar-month-header .pager-button:focus {
    background-color: rgba(255, 255, 255, 0.1) !important;
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.calendar-day:selected,
.calendar .calendar-day:checked,
.calendar .calendar-day:active,
.calendar .calendar-month-header .pager-button:active {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: rgba(255, 255, 255, 0.19) !important;
}
.calendar-day:selected:focus,
.calendar .calendar-day:checked:focus {
    background-color: rgba(255, 255, 255, 0.19) !important;
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.calendar .calendar-day:active:hover,
.calendar .calendar-day:checked:hover {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
.calendar .calendar-day.calendar-today:selected,
.calendar .calendar-day.calendar-today:checked {
    color: #ffffff !important;
    background-color: #3584e4 !important;
    color: -st-accent-fg-color !important;
    background-color: -st-accent-color !important;
}
.calendar .calendar-day.calendar-today:hover,
.calendar .calendar-day.calendar-today:checked:hover,
.calendar .calendar-day.calendar-today:selected:hover {
    color: #ffffff !important;
    background-color: #468ee6 !important;
    background-color: st-lighten(-st-accent-color, 4%) !important;
}
.calendar .calendar-day.calendar-today:active,
.calendar .calendar-day.calendar-today:checked:active,
.calendar .calendar-day.calendar-today:selected:active {
    color: #ffffff !important;
    background-color: #5d9ce9 !important;
    background-color: st-lighten(-st-accent-color, 9%) !important;
}
.calendar .calendar-day.calendar-today:focus,
.calendar .calendar-day.calendar-today:checked:focus {
    background-color: #3986e4 !important;
    background-color: st-mix(st-mix(-st-accent-color, #ffffff, 60%), -st-accent-color, 5%) !important;
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, #ffffff, 60%), 0.2) !important;
}
.calendar .calendar-day.calendar-today:selected:focus {
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-lighten(-st-accent-color, 30%), 0.2) !important;
}
.quick-toggle:checked {
    color: #ffffff;
    background-color: #3584e4 !important;
    color: -st-accent-fg-color;
    background-color: -st-accent-color !important;
}
.quick-toggle:checked:hover,
.quick-toggle:hover:checked {
    color: #ffffff;
    background-color: #468ee6 !important;
    color: -st-accent-fg-color;
    background-color: st-lighten(-st-accent-color, 4%) !important;
}
.quick-toggle:checked:active,
.quick-toggle:active:checked {
    color: #ffffff;
    background-color: #5d9ce9 !important;
    color: -st-accent-fg-color;
    background-color: st-lighten(-st-accent-color, 9%) !important;
}
.quick-toggle-has-menu .quick-toggle-menu-button:checked {
    color: #ffffff;
    background-color: #327bd4 !important;
    color: -st-accent-fg-color;
    background-color: st-mix(-st-accent-color, #ffffff, 85%) !important;
}
.quick-toggle-has-menu .quick-toggle-menu-button:checked:hover {
    color: #ffffff;
    background-color: #64a0ea !important;
    color: -st-accent-fg-color;
    background-color: st-lighten(st-mix(-st-accent-color, #ffffff, 85%), 4%) !important;
}
.quick-toggle-has-menu .quick-toggle-menu-button:checked:active {
    color: #ffffff;
    background-color: #7baeed !important;
    color: -st-accent-fg-color;
    background-color: st-lighten(st-mix(-st-accent-color, #ffffff, 85%), 9%) !important;
}
.quick-toggle:checked:focus,
.quick-toggle-has-menu .quick-toggle-menu-button:checked:focus,
.quick-toggle-has-menu .quick-toggle-menu-button:focus:checked {
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-lighten(-st-accent-color, 30%), 0.2) !important;
}
.quick-toggle-has-menu:checked .quick-toggle-separator {
    background-color: rgba(255, 255, 255, 0.3);
    background-color: st-mix(-st-accent-fg-color, -st-accent-color, 30%);
}
/* turtle-shell: the icon badge of a split tile that opens its menu
   (js/ui/turtle/controls/tileLayout.js), like the arrow button */
.turtle-tile-badge {
    color: rgba(255, 255, 255, 0.9);
    background-color: rgba(255, 255, 255, 0.14) !important;
}
.turtle-tile-badge:hover {
    background-color: rgba(255, 255, 255, 0.19) !important;
}
.turtle-tile-badge:active {
    background-color: rgba(255, 255, 255, 0.34) !important;
}
.turtle-tile-badge:focus {
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.turtle-tile-badge:checked {
    color: -st-accent-fg-color;
    background-color: -st-accent-color !important;
}
.turtle-tile-badge:checked:hover {
    background-color: st-lighten(-st-accent-color, 4%) !important;
}
.turtle-tile-badge:checked:active {
    background-color: st-lighten(-st-accent-color, 9%) !important;
}
.popup-menu-content StEntry,
.quick-settings StEntry,
.quick-toggle-menu StEntry,
.message StEntry,
.modal-dialog StEntry,
.run-dialog StEntry,
.clipboard-dialog StEntry {
    background-color: rgba(255, 255, 255, 0.1) !important;
    color: rgba(255, 255, 255, 0.7) !important;
}
.popup-menu-content StEntry:focus,
.quick-settings StEntry:focus,
.quick-toggle-menu StEntry:focus,
.message StEntry:focus,
.modal-dialog StEntry:focus,
.run-dialog StEntry:focus,
.clipboard-dialog StEntry:focus {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.popup-menu-content StEntry:insensitive,
.quick-settings StEntry:insensitive,
.quick-toggle-menu StEntry:insensitive,
.message StEntry:insensitive,
.modal-dialog StEntry:insensitive,
.run-dialog StEntry:insensitive,
.clipboard-dialog StEntry:insensitive {
    background-color: rgba(255, 255, 255, 0.05) !important;
    color: rgba(255, 255, 255, 0.5) !important;
}
.popup-menu-content StEntry StLabel.hint-text,
.quick-settings StEntry StLabel.hint-text,
.quick-toggle-menu StEntry StLabel.hint-text,
.message StEntry StLabel.hint-text,
.modal-dialog StEntry StLabel.hint-text,
.run-dialog StEntry StLabel.hint-text,
.clipboard-dialog StEntry StLabel.hint-text {
    color: rgba(255, 255, 255, 0.5) !important;
}
/* blur-my-shell: menu-items.css */
.quick-settings .quick-slider,
.quick-settings .quick-slider:hover,
.quick-settings .quick-slider:focus,
.quick-settings .quick-slider:active,
.quick-settings .quick-slider:checked,
.quick-slider .slider-bin,
.quick-slider .slider-bin:hover,
.quick-slider .slider-bin:focus,
.quick-slider .icon-button,
.quick-slider .button {
    background-color: transparent !important;
    border-color: transparent;
    box-shadow: none;
}
.quick-slider .icon-button:hover,
.quick-slider .button:hover {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
.quick-settings .quick-slider:focus,
.quick-slider .slider-bin:focus,
.quick-slider .icon-button:focus,
.quick-slider .button:focus {
    background-color: rgba(255, 255, 255, 0.1) !important;
    box-shadow: inset 0 0 0 2px rgba(53, 132, 228, 0.5) !important;
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.quick-slider .icon-button:active,
.quick-slider .button:active {
    background-color: rgba(255, 255, 255, 0.19) !important;
}
.popup-menu-item,
.popup-menu-item:hover,
.popup-menu-item:focus,
.popup-menu-item:selected,
.popup-menu-item:active,
.popup-menu-item:checked {
    color: rgba(255, 255, 255, 0.9);
}
.popup-menu-item:insensitive,
.popup-inactive-menu-item:insensitive {
    color: rgba(255, 255, 255, 0.5);
}
.popup-menu-item:hover,
.popup-menu-item:focus {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
.popup-menu-item:active,
.popup-menu-item:open,
.popup-menu-item:checked {
    background-color: rgba(255, 255, 255, 0.19) !important;
}
/* turtle-shell: the window picker's windows (js/ui/turtle/dockApps.js) */
.turtle-window-picker-item:hover,
.turtle-window-picker-item:focus {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
.turtle-window-picker-item:active {
    background-color: rgba(255, 255, 255, 0.19) !important;
}
/* turtle-shell: plain buttons in menus and quick settings (e.g. an
   extension's choices). Not !important, so a more specific rule of the
   extension's own (its :checked color) still wins. */
.popup-menu-content .button {
    color: rgba(255, 255, 255, 0.9);
    background-color: rgba(255, 255, 255, 0.1);
    border-color: transparent;
    box-shadow: none;
}
.popup-menu-content .button:hover,
.popup-menu-content .button:focus {
    background-color: rgba(255, 255, 255, 0.15);
}
.popup-menu-content .button:focus {
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2);
}
.popup-menu-content .button:checked {
    background-color: rgba(255, 255, 255, 0.19);
}
.popup-menu-content .button:active {
    background-color: rgba(255, 255, 255, 0.3);
}
.popup-menu-content .button:insensitive {
    color: rgba(255, 255, 255, 0.35);
    background-color: rgba(255, 255, 255, 0.05);
}
/* turtle-shell: the screenshot UI's panel (js/ui/screenshot.js) */
.screenshot-ui-panel {
    color: rgba(255, 255, 255, 0.9);
}
.screenshot-ui-type-button,
.screenshot-ui-show-pointer-button {
    color: rgba(255, 255, 255, 0.9);
    background-color: transparent !important;
    box-shadow: none !important;
}
.screenshot-ui-type-button:hover,
.screenshot-ui-type-button:focus,
.screenshot-ui-show-pointer-button:hover,
.screenshot-ui-show-pointer-button:focus {
    background-color: rgba(255, 255, 255, 0.12) !important;
}
.screenshot-ui-type-button:checked,
.screenshot-ui-show-pointer-button:checked {
    background-color: rgba(255, 255, 255, 0.19) !important;
}
.screenshot-ui-type-button:active,
.screenshot-ui-show-pointer-button:active {
    background-color: rgba(255, 255, 255, 0.3) !important;
}
.screenshot-ui-type-button:insensitive {
    color: rgba(255, 255, 255, 0.35) !important;
}
.screenshot-ui-shot-cast-container {
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.screenshot-ui-shot-cast-button:hover,
.screenshot-ui-shot-cast-button:focus {
    background-color: rgba(255, 255, 255, 0.15) !important;
}
/* turtle-shell: Edit Mode's Controls Palette (js/ui/turtle/controls/editMode.js) */
.turtle-controls-palette {
    color: rgba(255, 255, 255, 0.9);
}
.turtle-controls-palette .button {
    color: rgba(255, 255, 255, 0.9);
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.turtle-controls-palette .button:hover,
.turtle-controls-palette .button:focus {
    background-color: rgba(255, 255, 255, 0.15) !important;
}
.turtle-controls-palette .button:active {
    background-color: rgba(255, 255, 255, 0.3) !important;
}
.turtle-controls-palette .button:focus,
.turtle-controls-palette StEntry:focus {
    box-shadow: inset 0 0 0 2px st-transparentize(st-mix(-st-accent-color, rgba(255, 255, 255, 0.9), 60%), 0.2) !important;
}
.turtle-controls-palette StEntry {
    color: rgba(255, 255, 255, 0.9) !important;
    background-color: rgba(255, 255, 255, 0.1) !important;
}
.turtle-controls-palette StEntry StLabel.hint-text {
    color: rgba(255, 255, 255, 0.5) !important;
}
.turtle-controls-palette-section-title {
    color: rgba(255, 255, 255, 0.6);
}
.turtle-controls-palette-item:hover {
    background-color: rgba(255, 255, 255, 0.13) !important;
}
`;

const CONTROL_FILL_RE =
    /((?:background(?:-color)?|border-color|-barlevel-background-color)\s*:\s*rgba\()255,\s*255,\s*255,/g;

/**
 * Returns POPUP_CSS with translucent control backgrounds/borders tinted to
 * `controlRgb` (keeping text white for legibility).
 *
 * @param {{r: number, g: number, b: number}|null} controlRgb
 * @returns {string}
 */
export function buildPopupCss(controlRgb) {
    if (!controlRgb)
        return POPUP_CSS;
    const {r, g, b} = controlRgb;
    if (r === 255 && g === 255 && b === 255)
        return POPUP_CSS;
    return POPUP_CSS.replace(CONTROL_FILL_RE, `$1${r}, ${g}, ${b},`);
}
