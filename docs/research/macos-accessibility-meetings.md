# macOS Accessibility Inspection for Zoom, Google Meet, and Teams

This research report analyzes macOS Accessibility (`AXUIElement` / `AXObserver`), window-enumeration (`CGWindowListCopyWindowInfo` / `SCShareableContent`), and `NSWorkspace` heuristics for `meeting-capture-kit` on macOS 14.2+ (Apple Silicon), without browser extensions or Chrome DevTools Protocol (CDP).

---

## 1. Meeting Window Detection Mechanics on macOS

### 1.1 API Surface Comparison

macOS exposes four distinct mechanisms for discovering a running **Meeting Window** (`NSWorkspace`, `CGWindowListCopyWindowInfo` / `SCShareableContent`, `AXUIElement`, and AppleScript / Apple Events), each with different visibility boundaries and TCC (Transparency, Consent, and Control) permission costs:

| Mechanism | Primary APIs | Sees Other Spaces / Minimized? | Sees Background Browser Tabs? | macOS TCC Permission Required |
| :--- | :--- | :--- | :--- | :--- |
| **Process & Space Lifecycle** | `NSWorkspace.runningApplications`, `NSWorkspace.activeSpaceDidChangeNotification` | App-level only (no window titles) | No | None |
| **Core Graphics / ScreenCaptureKit** | [`CGWindowListCopyWindowInfo`](https://developer.apple.com/documentation/coregraphics/cgwindowlistcopywindowinfo(_:_:)), [`SCShareableContent`](https://developer.apple.com/documentation/screencapturekit/scshareablecontent) | Yes with `.optionAll` (omitted by `.optionOnScreenOnly`) | No | **Screen & System Audio Recording** required for `kCGWindowName` of other apps ([`CGPreflightScreenCaptureAccess`](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess())) |
| **Accessibility API** | [`AXUIElementCreateApplication`](https://developer.apple.com/documentation/application_services/axuielementcreateapplication(_:)), `kAXWindowsAttribute`, `kAXTitleAttribute`, `kAXMenuBarAttribute`, `AXWebArea` (`AXURL`) | **Active Space only** via public `kAXWindowsAttribute` (inactive Spaces omitted without private SPIs) | **Active tab only** per window | **Accessibility** only ([`AXIsProcessTrustedWithOptions`](https://developer.apple.com/documentation/application_services/axisprocesstrustedwithoptions(_:))) |
| **AppleScript / Apple Events** | `NSAppleScript` / `osascript` targeting browser scripting dictionaries | Yes (scriptable browser windows) | **Yes** (`URL of every tab of every window`) | **Automation** (`kTCCServiceAppleEvents`) **per target app**, plus [`NSAppleEventsUsageDescription`](https://developer.apple.com/documentation/foundation/nsappleeventsusagedescription) |

**Key implication for `meeting-capture-kit`:** Since macOS Catalina, `CGWindowListCopyWindowInfo` returns `nil` or strips `kCGWindowName` for other applications' windows unless **Screen Recording** TCC is granted, and Apple recommends migrating window enumeration to [`SCShareableContent`](https://developer.apple.com/documentation/screencapturekit/scshareablecontent) (which also requires Screen Recording permission). If `meeting-capture-kit` captures system audio via macOS 14.2+ Core Audio Process Taps rather than ScreenCaptureKit video, relying on **`AXUIElement` + `NSWorkspace`** avoids forcing a Screen Recording prompt solely to read window titles.

---

### 1.2 Platform-Specific Active Call vs. Idle Window Heuristics

#### Zoom Desktop App (`us.zoom.xos`)
Zoom's macOS client (`bundleIdentifier == "us.zoom.xos"`, process name `zoom.us`) splits its UI across independent Cocoa and custom-rendered floating windows rather than a single monolithic window:

* **Idle vs. Active Window Titles:**
  * **Idle main window:** Titled `"Zoom Workplace"` (following Zoom's 6.0 rebrand; formerly `"Zoom"`).
  * **Active meeting / webinar windows:** Generic `"Zoom Meeting"` or `"Zoom Webinar"`, or dynamic meeting topic strings depending on client state and security settings.
  * **Screen-share & minimized states:** During screen sharing or when minimized to floating view, Zoom collapses/replaces the stage with an independent floating toolbar at `NSWindow.Level.floating` or higher (commonly observed with a blank or share-statusbar title) and hides its own windows from remote capture unless *"Show Zoom windows during screen share"* is enabled.
* **Reliable Pure-AX Active-Call Signal (`AXMenuBar`):** Because Zoom window titles vary across webinars, waiting rooms, custom topics, and screen-share layouts, open-source macOS Zoom detectors (e.g., [`SwiftBar-Zoom-Plugins`](https://github.com/nickjvturner/SwiftBar-Zoom-Plugins)) check for the presence of the **`Meeting`** menu bar item (and sub-items such as `"Mute Audio"` / `"Unmute Audio"`, `"Start Video"` / `"Stop Video"`, `"Leave Meeting"` / `"End Meeting"`). Reading `kAXMenuBarAttribute` directly via `AXUIElement` on `us.zoom.xos` gives the same high-confidence active-call and local-mute signal **without** invoking AppleScript `System Events` (avoiding an extra `Automation` prompt).
* **URL Extraction Caveat:** Commercial desktop SDKs (such as [Recall.ai's Desktop Recording SDK](https://docs.recall.ai/docs/desktop-recording-sdk-supported-platforms)) note that Zoom meeting URLs are not reliably exposed in window titles, require restarting Zoom once after first install for their macOS URL hook, and do not guarantee the `pwd` query parameter.

#### Google Meet in Chromium Browsers & Safari
Target browser bundle identifiers:
* **Google Chrome:** `com.google.Chrome`
* **Brave:** `com.brave.Browser`
* **Arc:** `company.thebrowser.Browser`
* **Safari:** `com.apple.Safari`

* **Window Title & URL Structure:**
  * Google Meet URLs follow `https://meet.google.com/xxx-xxxx-xxx` (a 10-character hyphenated meeting code) ([Google Meet Help](https://support.google.com/meet/answer/9303069)).
  * **Idle / landing page:** Browser tab/window title displays generic `"Google Meet"` or `"Meet"`.
  * **Lobby / active call:** Title transitions to `"Meet - xxx-xxxx-xxx"` or `"Meet - <Google Calendar Event Name>"` (often suffixed by browser name in `AXTitle`). Because the lobby and active call can share the same meeting-code title, confirming an active call requires either checking the AX tree for in-call controls (e.g., `"Leave call"` button) or correlating with active browser audio/microphone usage.
* **Reading the Active Tab URL via Pure `AXUIElement` (No AppleScript):**
  * **Safari (`com.apple.Safari`):** WebKit natively exposes `AXWebArea` inside the window hierarchy with `kAXURLAttribute` (`AXURL`) returning the committed page `NSURL`, as well as `AXDocument` and the toolbar address field (`WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD` / `AXSafariAddressAndSearchField`). Querying `AXWebArea` → `AXURL` is preferred over the address bar `AXTextField`, which reflects in-progress user typing. *(Note: [Recall.ai](https://docs.recall.ai/docs/desktop-recording-sdk-supported-platforms) requires Full Disk Access on macOS for Safari Google Meet URL fallback when not relying purely on AX.)*
  * **Chrome (`com.google.Chrome`) and Brave (`com.brave.Browser`):** Chromium **lazy-loads** its accessibility tree ([Chromium Accessibility Design Doc](https://chromium.org/developers/design-documents/accessibility)). Without enabling `AXEnhancedUserInterface` (Section 2.1), `AXWebArea` and deep UI elements remain shallow or unpopulated. Once enabled, `AXWebArea` exposes `AXURL` cleanly; traversing to the toolbar `AXTextField` (`"Address and search bar"`) can act as a fallback but may return a stripped display string or user draft.
  * **Arc (`company.thebrowser.Browser`):** Built on Chromium but renders tabs and controls in a collapsible custom sidebar rather than a classic top Omnibox toolbar. Hardcoded toolbar-to-`AXTextField` paths break when the sidebar collapses or split views are active; searching for `AXWebArea` → `AXURL` (with `AXEnhancedUserInterface` enabled) is the most resilient pure-AX method.
* **Background Tab Blind Spot:** Pure `AXUIElement` and window-title heuristics only observe the **active tab** of each browser window. If a user switches to another tab in the same browser window during a Google Meet call, the window title and `AXWebArea` switch to the foreground tab. Enumerating background tabs requires either AppleScript (`Automation` TCC prompt per browser) or maintaining **Recording Session** continuity via browser PID + audio-stream presence once the call is detected.

#### Microsoft Teams (`com.microsoft.teams2` + Teams Web)
* **macOS Architecture (New Teams vs. Classic Teams):**
  * Classic Teams (`com.microsoft.teams`, deprecated) ran on Electron.
  * **New Microsoft Teams (`com.microsoft.teams2`, process `MSTeams`)** on macOS is **neither Electron nor `WKWebView`**—contrary to a common misconception. As documented by Microsoft ([Advantages of the New Architecture](https://techcommunity.microsoft.com/t5/microsoft-teams-blog/microsoft-teams-advantages-of-the-new-architecture/ba-p/3775704)) and binary/entitlement analyses ([Cisco Talos](https://blog.talosintelligence.com/how-multiple-vulnerabilities-in-microsoft-apps-for-macos-pave-the-way-to-stealing-permissions/)), New Teams on macOS embeds the Chromium-based **Microsoft Edge Framework** (`libEmbeddedBrowserWebView.dylib`) inside a helper bundle (`Microsoft Teams WebView.app`, `com.microsoft.teams2.helper`) alongside `com.microsoft.teams2.modulehost` to render its React / Fluent UI interface.
* **Call Window vs. Main Chat Window:**
  * New Teams pops active meetings into separate windows, but `kAXTitleAttribute` frequently collapses to generic strings (`"Microsoft Teams"`, `"Teams call"`, or compact/screen-share titles) rather than a guaranteed meeting prefix.
  * Reliable active-call detection combines: (1) enumerating multiple `AXWindow` elements under `com.microsoft.teams2` (and checking `com.microsoft.teams2.modulehost` / active media helper presence), and (2) walking the meeting window's `AXWebArea` for in-call controls such as a button with `aria-label="Leave"` (or localized equivalent) or the `Participants` / `People` region.
  * **Teams Web** in Chromium/Safari follows the browser detection mechanics above (title suffix `| Microsoft Teams` and URLs under `teams.microsoft.com` / `teams.live.com`).
  * **URL Extraction Caveat:** [Recall.ai's platform docs](https://docs.recall.ai/docs/desktop-recording-sdk-supported-platforms) note that extracting Teams desktop URLs on macOS requires Full Disk Access (via local app storage) and that 1:1 *"Call now"* calls do not have a meeting URL.

---

## 2. Active Speaker & Participant Inspection via `AXUIElement`

### 2.1 Critical Distinction: `AXManualAccessibility` (Electron) vs. `AXEnhancedUserInterface` (Chromium)

A crucial primary-source distinction governs how `meeting-capture-kit` wakes up DOM accessibility trees on macOS without VoiceOver running:

1. **`AXManualAccessibility` is Electron-specific—NOT implemented in standard Google Chrome / Chromium:**
   * Electron introduced the custom application-level attribute `AXManualAccessibility` in [PR #10305](https://github.com/electron/electron/pull/10305), implemented in [`shell/browser/mac/electron_application.mm`](https://github.com/electron/electron/blob/main/shell/browser/mac/electron_application.mm) and documented in [Electron's Accessibility Tutorial](https://github.com/electron/electron/blob/main/docs/tutorial/accessibility.md).
   * Setting `AXUIElementSetAttributeValue(axApp, "AXManualAccessibility" as CFString, kCFBooleanTrue)` wakes Chromium's accessibility subsystem inside Electron apps **without** triggering macOS window-manager regressions.
   * Standard Chromium builds (Google Chrome, Brave, Arc) do **not** expose `AXManualAccessibility`.

2. **Standard Chromium browsers watch `AXEnhancedUserInterface`:**
   * In Chromium's macOS `NSApplication` subclass (`BrowserCrApplication` in [`chrome/browser/chrome_browser_application_mac.mm`](https://source.chromium.org/chromium/chromium/src/+/main:chrome/browser/chrome_browser_application_mac.mm)), Chromium overrides `-accessibilitySetValue:forAttribute:` to detect when an assistive client sets the undocumented macOS attribute **`AXEnhancedUserInterface`** to `true`, coordinated with [`content/browser/accessibility/browser_accessibility_state_impl_mac.mm`](https://source.chromium.org/chromium/chromium/src/+/main:content/browser/accessibility/browser_accessibility_state_impl_mac.mm).
   * Enabling `AXEnhancedUserInterface` activates `ui::kAXModeComplete` (full DOM serialization across renderer processes). Chromium includes debouncing (`enableScreenReaderCompleteModeAfterDelay:`) and `AutoDisableAccessibility` teardown logic to mitigate spurious toggles.

3. **Performance, Memory, and Window-Manager Side Effects:**
   * **Memory & CPU overhead:** Forcing `kAXModeComplete` builds and continuously updates native `NSAccessibility` mirror trees for every DOM mutation across open tabs/renderers, causing measurable RAM and CPU growth ([Chromium Accessibility Design Doc](https://chromium.org/developers/design-documents/accessibility)).
   * **Window-manager freezes:** Setting or rapidly toggling `AXEnhancedUserInterface` on Chromium apps is a well-documented cause of 0.5–3 second UI hitches and broken window-resizing/snapping in macOS window managers (e.g., Magnet, Rectangle, BetterTouchTool) when repositioning via `AXUIElementSetAttributeValue`.
   * **Process lifecycle drops:** In multi-process Chromium/Electron architectures, renderer crashes or process swaps can drop accessibility state on newly spawned subframes/renderers, requiring re-verification.
   * **Recommendation for `meeting-capture-kit`:** Never set `AXEnhancedUserInterface` globally on all browsers at startup and never rapidly toggle it on/off. Set `AXEnhancedUserInterface = true` **only** on the specific Chromium/Teams process hosting an active **Recording Session** (and try `AXManualAccessibility` first for Electron targets), leaving it untouched during passive idle detection.

---

### 2.2 Exposed AX Elements & Active-Speaker Reliability by Platform

| Platform | AX Tree Accessibility | Exposed Participant / Roster Elements | Active Speaker Signal via AX | Reliability Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Google Meet** (Chrome/Brave/Arc/Safari) | Full DOM via `AXWebArea` (native in Safari; requires `AXEnhancedUserInterface` in Chromium) | Video tiles carry `AXTitle`/`AXDescription` from `aria-label` (local self-view explicitly labeled `"You"` / `"You (Name)"`); open **People** panel exposes participant list items with mute/pin status | **No persistent `"is speaking"` `aria-label` on tiles.** Active speech is primarily visual (CSS blue border / animated wave tied to `data-participant-id`). Screen readers use on-demand shortcut `Control + Command + S` ([Google Meet Shortcuts](https://support.google.com/meet/answer/9355852), [Screen Reader Guide](https://support.google.com/meet/answer/7338870)) triggering `aria-live` announcements, or live captions if enabled. | **Moderate for roster / Low-to-Moderate for continuous active speaker** (unless captions are enabled or `aria-live` updates occur). Frequent DOM grid re-renders invalidate cached `AXUIElement` handles (`kAXErrorInvalidUIElement` / `-25202`). |
| **Zoom Desktop** (`us.zoom.xos`) | Hybrid: native Cocoa menus/panels + custom-rendered video stage | **Participants panel** (`Cmd + U`) and **Chat panel** expose standard `AXTable`/`AXRow` and buttons; `AXMenuBar` exposes mute/share/meeting state | **Video stage (Gallery & Active Speaker views) is largely opaque** to `AXUIElement`—active speaker borders and rapid tile swaps are custom-drawn and do not stream reliably via AX. Zoom's [Screen Reader Alerts](https://support.zoom.com/hc/en-us/articles/360032997451-Using-screen-reader-alerts) (`Settings > Accessibility`) cover discrete events (join/leave/chat/share), not continuous speech intervals. | **High for call/mute state; Low for AX active-speaker tracking** (requires Zoom SDK or audio diarization fallback). |
| **Microsoft Teams** (`com.microsoft.teams2` & Web) | Chromium Edge WebView (`Microsoft Teams WebView.app`) exposes `AXWebArea` (requires `AXEnhancedUserInterface` when VoiceOver is off) | Fluent UI ARIA controls: `button` `"Leave"`, `button` `"People"` / `"Participants"` (`aria-expanded`), `region`/`listitem` roster entries with mute/hand-raised state ([Microsoft Screen Reader Docs](https://support.microsoft.com/en-us/office/use-a-screen-reader-to-join-a-meeting-in-microsoft-teams-243e882a-2895-46aa-83a3-b452814b7e8d)) | Dynamic `aria-label` state updates (e.g., speaking/muted status) and `aria-live="polite"` announcements exist on tiles/roster items, but active-speaker AX parity varies across Teams releases and isolated helper processes (`com.microsoft.teams2.helper`) can lose focus/AX sync. | **Moderate for call detection & roster; Fragile for real-time active speaker** (breaks across Fluent UI updates or when roster pane is closed). |

**Architectural takeaway for `meeting-capture-kit`:** Treat AX active-speaker inspection as a **best-effort enrichment layer** for `Speaker Event` attribution on the `system` audio track, always falling back cleanly to an unattributed **Remote Participant** (while attributing the `microphone` track directly to the **Local Participant**) whenever the AX tree lacks live speaking attributes, the Participants pane is closed, or Zoom's custom stage is opaque.

---

## 3. Observation Mechanism, Edge Cases & TCC Permissions

### 3.1 `AXObserver` Notifications vs. Bounded Polling

Using [`AXObserverCreate`](https://developer.apple.com/documentation/applicationservices/1542643-axobservercreate) and [`AXObserverAddNotification`](https://developer.apple.com/documentation/applicationservices/axobserveraddnotification(_:_:_:_:)) attached to a dedicated `CFRunLoop` via `AXObserverGetRunLoopSource` provides push-based notifications for:
* [`kAXWindowCreatedNotification`](https://developer.apple.com/documentation/appkit/kaxwindowcreatednotification) & `kAXUIElementDestroyedNotification` (new/closed windows)
* [`kAXTitleChangedNotification`](https://developer.apple.com/documentation/applicationservices/kaxtitlechangednotification) (tab switches, meeting joins/leaves, calendar title loads)
* [`kAXFocusedUIElementChangedNotification`](https://developer.apple.com/documentation/applicationservices/kaxfocuseduielementchangednotification) & [`kAXValueChangedNotification`](https://developer.apple.com/documentation/appkit/kaxvaluechangednotification) (focus/value changes, e.g., address bar or live ARIA controls)
* `kAXWindowMiniaturizedNotification` & `kAXWindowDeminiaturizedNotification`

**Why pure `AXObserver` is insufficient alone:**
1. **Silent registration failures:** Registering notifications before a target app finishes initializing its UI can fail with `kAXErrorNotificationUnsupported`.
2. **Stale references on dynamic DOMs:** Web apps (Google Meet, Teams) frequently tear down and recreate participant nodes, causing cached `AXUIElement` handles to return `kAXErrorInvalidUIElement` (`-25202`).
3. **Run loop & hidden-app stalls:** Callbacks stop if the observer's `CFRunLoop` exits, if the target app is hidden (`Cmd + H`), or when windows live on inactive macOS Spaces.
4. **No cross-Space AX notification:** macOS does not emit an `AXObserver` event when the user switches Mission Control Spaces; the Native Bridge must subscribe to [`NSWorkspace.activeSpaceDidChangeNotification`](https://developer.apple.com/documentation/appkit/nsworkspace/activespacedidchangenotification) alongside `NSWorkspace` app launch/terminate/hide notifications.

**Recommended Hybrid Architecture for the Native Bridge:**
* **Idle / Discovery Mode:** `NSWorkspace` process/space notifications + per-target-PID `AXObserver` (`kAXWindowCreatedNotification`, `kAXTitleChangedNotification`, `kAXUIElementDestroyedNotification`) backed by a **low-frequency reconciliation poll (2–5 s)** to catch missed transitions or Space switches.
* **Active Recording Session Mode:** Bounded, depth-capped AX subtree poll (**250–500 ms**, max traversal depth / node budget) scoped strictly to the bound Meeting Window's `AXWebArea` or `AXMenuBar`—never full-tree unbounded recursion—with automatic handle re-resolution on `-25202` errors.

---

### 3.2 Behavior Under Minimized, Hidden, Other-Space, Occluded & Screen-Share States

| Window State | `AXWindows` Visibility | `AXObserver` Behavior | Recommended Handling in Native Bridge |
| :--- | :--- | :--- | :--- |
| **Minimized** (`kAXMinimizedAttribute == true`) | Window remains queryable on its Space, but web renderers throttle DOM/UI updates | Fires `kAXWindowMiniaturizedNotification` / `kAXWindowDeminiaturizedNotification`; live DOM notifications may pause | Keep Recording Session alive; pause AX speaker polling until deminiaturized or fall back to unattributed Remote Participant |
| **Hidden (`Cmd + H`)** | App windows suppressed from active rendering cycles | Window-level notifications stall; tracked via `NSWorkspace.didHideApplicationNotification` | Do **not** end Recording Session on hide; rely on audio/process continuity |
| **Other macOS Space** | **Omitted by public `kAXWindowsAttribute`** (and by `CGWindowListCopyWindowInfo(.optionOnScreenOnly)`). Tools like [`AltTab`](https://github.com/lwouis/alt-tab-macos) resort to private SkyLight/AX SPIs (`_AXUIElementCreateWithRemoteToken`) to brute-force handles across Spaces—unsuitable for a clean public SDK. | No AX notifications fire for Space transitions; listen to `NSWorkspace.activeSpaceDidChangeNotification` | Keep Recording Session bound to PID/window metadata across Space switches; re-attach `AXUIElement` when returning to the Meeting Window's Space |
| **Occluded (behind other windows on same Space)** | Still present in `AXWindows` | Continues firing window/title events, though Chromium/WebView may throttle backgrounded visual timers | Continue bounded AX polling if DOM remains live; degrade gracefully on stale/empty reads |
| **Screen-Share Layout** | Zoom spawns a floating share toolbar (`NSWindow.Level.floating`) and may collapse the main stage; Teams switches to compact floating view; Google Meet often moves to a background tab | `kAXTitleChangedNotification` / `kAXUIElementDestroyedNotification` may fire on the original main window while the call stays active | Never terminate a Recording Session solely on original `AXWindow` disappearance—verify call end via Zoom `AXMenuBar` (`Meeting` menu gone), browser/Teams audio tap silence + `Leave` control absence, or process exit |

---

### 3.3 macOS TCC Permissions Matrix

Comparing TCC prompts triggered by pure `AXUIElement` vs. AppleScript, Core Graphics, and Full Disk Access ([Recall.ai macOS Permissions Docs](https://docs.recall.ai/docs/macos-permissions), [Apple Developer Documentation](https://developer.apple.com/documentation/foundation/nsappleeventsusagedescription)):

| TCC Permission | System Settings Pane | Triggered By | Required for `meeting-capture-kit`? |
| :--- | :--- | :--- | :--- |
| **Accessibility** (`kTCCServiceAccessibility`) | *Privacy & Security → Accessibility* | [`AXIsProcessTrustedWithOptions`](https://developer.apple.com/documentation/application_services/axisprocesstrustedwithoptions(_:)) + `AXUIElement` / `AXObserver` | **Yes (Core)** — enables Meeting Window title detection, Zoom `AXMenuBar` inspection, browser active-tab `AXURL`, and best-effort AX speaker/participant inspection. |
| **Automation** (`kTCCServiceAppleEvents`) | *Privacy & Security → Automation* (one toggle **per controlled app**: Chrome, Safari, Arc, System Events, etc.) | AppleScript (`NSAppleScript` / `osascript`) or Apple Events ([`AEDeterminePermissionToAutomateTarget`](https://developer.apple.com/documentation/coreservices/aedeterminepermissiontoautomatetarget(_:_:_:_:))); requires [`NSAppleEventsUsageDescription`](https://developer.apple.com/documentation/foundation/nsappleeventsusagedescription) or fails with `-1743` | **Avoid by default.** Pure `AXUIElement` does **not** trigger Automation prompts. Only use AppleScript as an explicit opt-in if background browser tab URL enumeration is required. |
| **Screen & System Audio Recording** (`kTCCServiceScreenCapture`) | *Privacy & Security → Screen & System Audio Recording* | `kCGWindowName` in [`CGWindowListCopyWindowInfo`](https://developer.apple.com/documentation/coregraphics/cgwindowlistcopywindowinfo(_:_:)) or [`SCShareableContent`](https://developer.apple.com/documentation/screencapturekit/scshareablecontent) ([`CGPreflightScreenCaptureAccess`](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess())) | **Not required for AX-only detection** (and avoidable for audio-only capture on macOS 14.2+ if using Core Audio Process Taps instead of ScreenCaptureKit). Required only if capturing video or querying `kCGWindowName` across inactive Spaces. |
| **Full Disk Access** (`kTCCServiceSystemPolicyAllFiles`) | *Privacy & Security → Full Disk Access* | Reading protected app containers/history databases (e.g., [Recall.ai](https://docs.recall.ai/docs/desktop-recording-sdk-supported-platforms) requests FDA for Teams desktop and Safari Google Meet URL extraction) | **No** — avoid for a privacy-first open-source SDK. |

---

## References

* Apple Developer Documentation — [`AXUIElementCreateApplication(_:)`](https://developer.apple.com/documentation/application_services/axuielementcreateapplication(_:)), [`AXIsProcessTrustedWithOptions(_:)`](https://developer.apple.com/documentation/application_services/axisprocesstrustedwithoptions(_:)), [`AXObserverCreate`](https://developer.apple.com/documentation/applicationservices/1542643-axobservercreate), [`AXObserverAddNotification`](https://developer.apple.com/documentation/applicationservices/axobserveraddnotification(_:_:_:_:))
* Apple Developer Documentation — Notifications: [`kAXTitleChangedNotification`](https://developer.apple.com/documentation/applicationservices/kaxtitlechangednotification), [`kAXValueChangedNotification`](https://developer.apple.com/documentation/appkit/kaxvaluechangednotification), [`kAXFocusedUIElementChangedNotification`](https://developer.apple.com/documentation/applicationservices/kaxfocuseduielementchangednotification), [`kAXWindowCreatedNotification`](https://developer.apple.com/documentation/appkit/kaxwindowcreatednotification), [`NSWorkspace.activeSpaceDidChangeNotification`](https://developer.apple.com/documentation/appkit/nsworkspace/activespacedidchangenotification)
* Apple Developer Documentation — Window & TCC APIs: [`CGWindowListCopyWindowInfo(_:_:)`](https://developer.apple.com/documentation/coregraphics/cgwindowlistcopywindowinfo(_:_:)), [`CGPreflightScreenCaptureAccess()`](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess()), [`SCShareableContent`](https://developer.apple.com/documentation/screencapturekit/scshareablecontent), [`NSAppleEventsUsageDescription`](https://developer.apple.com/documentation/foundation/nsappleeventsusagedescription), [`AEDeterminePermissionToAutomateTarget`](https://developer.apple.com/documentation/coreservices/aedeterminepermissiontoautomatetarget(_:_:_:_:))
* Chromium Primary Sources — [`chrome_browser_application_mac.mm`](https://source.chromium.org/chromium/chromium/src/+/main:chrome/browser/chrome_browser_application_mac.mm), [`browser_accessibility_state_impl_mac.mm`](https://source.chromium.org/chromium/chromium/src/+/main:content/browser/accessibility/browser_accessibility_state_impl_mac.mm), [Chromium Accessibility Design Document](https://chromium.org/developers/design-documents/accessibility)
* Electron Primary Sources — [Accessibility Tutorial (`AXManualAccessibility`)](https://github.com/electron/electron/blob/main/docs/tutorial/accessibility.md), [`electron_application.mm`](https://github.com/electron/electron/blob/main/shell/browser/mac/electron_application.mm), [Electron PR #10305](https://github.com/electron/electron/pull/10305)
* Platform Docs & Architecture — [Google Meet: Join a meeting](https://support.google.com/meet/answer/9303069), [Google Meet: Use a screen reader](https://support.google.com/meet/answer/7338870), [Google Meet: Keyboard shortcuts](https://support.google.com/meet/answer/9355852), [Zoom: Using screen reader alerts](https://support.zoom.com/hc/en-us/articles/360032997451-Using-screen-reader-alerts), [Microsoft Teams: Use a screen reader to join a meeting](https://support.microsoft.com/en-us/office/use-a-screen-reader-to-join-a-meeting-in-microsoft-teams-243e882a-2895-46aa-83a3-b452814b7e8d), [Microsoft Teams: Advantages of the New Architecture](https://techcommunity.microsoft.com/t5/microsoft-teams-blog/microsoft-teams-advantages-of-the-new-architecture/ba-p/3775704), [Cisco Talos: Microsoft Apps for macOS Architecture Analysis](https://blog.talosintelligence.com/how-multiple-vulnerabilities-in-microsoft-apps-for-macos-pave-the-way-to-stealing-permissions/)
* Desktop Recording SDK & Open-Source macOS Tools — [Recall.ai: macOS Permissions](https://docs.recall.ai/docs/macos-permissions), [Recall.ai: Desktop Recording SDK Event Types](https://docs.recall.ai/docs/desktop-recording-sdk-event-types), [Recall.ai: Desktop Recording SDK Supported Platforms](https://docs.recall.ai/docs/desktop-recording-sdk-supported-platforms), [AltTab for macOS](https://github.com/lwouis/alt-tab-macos), [SwiftBar-Zoom-Plugins](https://github.com/nickjvturner/SwiftBar-Zoom-Plugins)
