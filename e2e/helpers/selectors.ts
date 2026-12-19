/**
 * Single source of truth for `data-testid` selectors used by E2E specs.
 *
 * The corresponding attributes are added to React components in the
 * "data-testid additions" patch. Keeping them centralised here means
 * a refactor that renames a testid only requires editing this file.
 */

export const sel = {
  // Top-level navigation
  sidebar: '[data-testid="sidebar"]',
  navConnections: '[data-testid="nav-connections"]',
  navCredentials: '[data-testid="nav-credentials"]',
  navForwards: '[data-testid="nav-forwards"]',
  navSettings: '[data-testid="nav-settings"]',
  navGitSync: '[data-testid="nav-git-sync"]',
  navLogs: '[data-testid="nav-logs"]',
  // The sidebar's two reorderable groups, and what a drag of one of their buttons shows.
  sidebarGroup: (group: "top" | "bottom") => `[data-testid="sidebar-${group}"]`,
  sidebarDragChip: '[data-testid="sidebar-drag-chip"]',
  settingsSidebarShow: (view: string) => `[data-testid="sidebar-show-${view.replace("_", "-")}"]`,
  settingsSidebarLabels: '[data-testid="sidebar-labels"]',
  sidebarMenuItem: (name: string) => `//*[@role="menuitem"][normalize-space()="${name}"]`,
  contextMenu: '[role="menu"]',
  appToast: '[data-testid="app-toast"]',
  appToastAction: '[data-testid="app-toast-action"]',
  // Each sidebar button's tooltip is `${its testid}-tooltip`.
  navTooltip: (navTestId: string) => `[data-testid="${navTestId}-tooltip"]`,

  // The right-hand column every editor and SCP panel opens in.
  appPanelSlot: '[data-testid="app-panel-slot"]',

  // Every view's header: its title (h1) and its buttons, on one line.
  viewHeader: '[data-slot="view-header"]',

  // Logs view: one row per entry, with `data-level` (info, warn, debug…), in one box per tab.
  logEntry: '[data-testid="log-entry"]',
  logList: '[data-testid="log-list"]',

  // Connection list (renders as either `connection-grid` or
  // `connection-list-rows`; specs use the row testid pattern).
  connectionList: '[data-testid="connection-grid"], [data-testid="connection-list-rows"]',
  connectionRow: (id: string) => `[data-testid="connection-row-${id}"]`,
  /** A connection's or a tag's color bar, inside its row, tile or tab. */
  itemIcon: "[data-item-icon]",
  connectionRowByName: (name: string) =>
    `[data-testid^="connection-row-"][data-name="${name}"]`,
  addConnectionButton: '[data-testid="add-connection-button"]',
  connectionFormSeveral: '[data-testid="connection-form-several"]',
  bulkCreatePaste: '[data-testid="bulk-create-paste"]',
  bulkCreatePasteRows: '[data-testid="bulk-create-paste-rows"]',
  bulkCreateCount: '[data-testid="bulk-create-count"]',
  bulkCreateRow: '[data-testid="bulk-create-row"]',
  bulkCreateAddRow: '[data-testid="bulk-create-add-row"]',
  bulkCreateProblem: '[data-testid="bulk-create-problem"]',
  // Scoped under a connection row (see connectionRowByName).
  // A row shows Connect and "More actions"; the rest are items of the menu that opens.
  connectionRowMoreButton: '[data-testid^="connection-more-"]',
  connectionRowCloneButton: '[data-testid^="clone-connection-"]',
  connectionRowDeleteButton: '[data-testid^="delete-connection-"]',
  connectionRowGoToTerminal: '[data-testid^="go-to-terminal-"]',
  /** First in a row's menu, as its play button: Connect. */
  connectionRowMenuConnect: '[data-testid^="row-menu-connect-"]',
  connectionRowDisconnect: '[data-testid^="disconnect-connection-"]',
  connectionRowOpenMark: '[data-testid^="connection-open-"]',
  connectionRowOpenInSplit: '[data-testid^="open-in-split-"]',
  connectionRowOpenInWindow: '[data-testid^="open-in-window-"]',
  connectionRowOpenNewLogin: '[data-testid^="open-new-login-"]',
  connectionSearchInput: '[data-testid="connection-search-input"]',
  connectionsNoMatch: '[data-testid="connections-no-match"]',
  connectionSearchClear: '[data-testid="connection-search-clear"]',

  // Connection form
  connectionForm: '[data-testid="connection-form"]',
  connectionFormName: '[data-testid="connection-form-name"]',
  connectionFormHost: '[data-testid="connection-form-host"]',
  connectionFormHostError: '[data-testid="connection-form-host-error"]',
  connectionFormPort: '[data-testid="connection-form-port"]',
  connectionFormAuthAsk: '[data-testid="connection-form-auth-ask"]',
  connectionFormCredential: '[data-testid="connection-form-credential"]',
  connectionFormCredentialNew: '[data-testid="connection-form-credential-new"]',
  connectionFormCredentialError: '[data-testid="connection-form-credential-error"]',
  // Inline Password authentication tab and its fields.
  connectionFormAuthPassword: '[data-testid="connection-form-auth-password"]',
  connectionFormInlineUsername: '[data-testid="connection-form-inline-username"]',
  connectionFormInlinePassword: '[data-testid="connection-form-inline-password"]',
  connectionFormSaveCredential: '[data-testid="connection-form-save-credential"]',
  connectionFormSaveCredentialName: '[data-testid="connection-form-save-credential-name"]',
  // Form-level error shown when a save is refused.
  connectionFormError: '[data-testid="connection-form-error"]',
  connectionFormNameError: "#name-error",
  // The Type dropdown, and the names of its options for `pickOption`.
  connectionFormType: '[data-testid="connection-form-type"]',
  // Under Type once it is Port forward; `pickConnectionKind` fills both.
  connectionFormForwardKind: '[data-testid="connection-form-forward-kind"]',
  connectionFormTypePortForward: 'Port forward',
  connectionFormKindDirect: 'Direct',
  connectionFormKindJumpHost: 'Jump host (-J)',
  connectionFormKindLocalForward: 'Local forward (-L)',
  connectionFormHopHost: '[data-testid="connection-form-hop-host"]',
  connectionFormHopPort: '[data-testid="connection-form-hop-port"]',
  connectionFormHopCredential: '[data-testid="connection-form-hop-credential"]',
  connectionFormTargetHost: '[data-testid="connection-form-target-host"]',
  connectionFormTargetPort: '[data-testid="connection-form-target-port"]',
  // The auth-section credential picker. In Direct mode it's *the*
  // credential. In jump host mode it is the target's credential (the
  // jump host has its own picker, see HopCredential).
  connectionFormTargetCredential: '[data-testid="connection-form-credential"]',
  connectionFormLocalPort: '[data-testid="connection-form-local-port"]',
  connectionFormBindAddress: '[data-testid="connection-form-bind-address"]',
  connectionFormBindWarning: '[data-testid="connection-form-bind-warning"]',
  /** On a saved forward's row, wherever it is listed: it listens where other machines reach it. */
  openForwardBadge: '[data-testid="open-forward-badge"]',
  connectionFormVerbosity: '[data-testid="connection-form-verbosity"]',
  connectionFormProxyCommand: '[data-testid="connection-form-proxy-command"]',
  connectionFormProxyCommandError: '[data-testid="connection-form-proxy-command-error"]',
  connectionFormHostKeyAlias: '[data-testid="connection-form-host-key-alias"]',
  /** The "?" beside a field's label, and the explanation it opens. */
  fieldHelp: (label: string) => `button[aria-label="About ${label}"]`,
  fieldHelpText: '[data-slot="tooltip-content"]',
  /** The name an icon button shows on hover (`Hint`); the pointer goes through it. */
  buttonHint: "[data-hint]",
  connectionFormHostKeyAliasError: '[data-testid="connection-form-host-key-alias-error"]',
  // Only rendered on Windows.
  connectionFormProxyWsl: '[data-testid="connection-form-proxy-wsl"]',
  connectionFormExtraArgs: '[data-testid="connection-form-extra-args"]',
  connectionFormExtraArgsError: '[data-testid="connection-form-extra-args-error"]',
  connectionFormSubmit: '[data-testid="connection-form-submit"]',
  connectionFormCancel: '[data-testid="connection-form-cancel"]',
  connectionFormAdvancedToggle: '[data-testid="conn-advanced-options-toggle"]',
  connectionFormTest: '[data-testid="connection-form-test"]',
  connectionFormTestResult: '[data-testid="connection-form-test-result"]',

  // Credential list / form
  credentialList: '[data-testid="credential-grid"], [data-testid="credential-list-rows"]',
  credentialRowByName: (name: string) =>
    `[data-testid^="credential-row-"][data-name="${name}"]`,
  addCredentialButton: '[data-testid="add-credential-button"]',
  credentialForm: '[data-testid="credential-form"]',
  credentialFormName: '[data-testid="credential-form-name"]',
  credentialFormNameError: '[data-testid="credential-form-name-error"]',
  credentialFormUsername: '[data-testid="credential-form-username"]',
  credentialFormUsernameError: '[data-testid="credential-form-username-error"]',
  credentialFormKindPassword: '[data-testid="credential-form-kind-password"]',
  credentialFormKindSshKey: '[data-testid="credential-form-kind-sshkey"]',
  credentialFormPassword: '[data-testid="credential-form-password"]',
  credentialFormPrivateKeyPath: '[data-testid="credential-form-private-key-path"]',
  credentialFormPrivateKey: '[data-testid="credential-form-private-key"]',
  credentialFormPassphrase: '[data-testid="credential-form-passphrase"]',
  credentialFormSubmit: '[data-testid="credential-form-submit"]',
  credentialFormCancel: '[data-testid="credential-form-cancel"]',
  // Edit mode fetches the credential's secrets on open; the form carries
  // `data-secrets-state` = none | loading | loaded | error.
  credentialFormSecretsState: (state: "none" | "loading" | "loaded" | "error") =>
    `[data-testid="credential-form"][data-secrets-state="${state}"]`,
  // Items of a credential row's menu (rowAction with credentialRowMoreButton).
  credentialRowEditButton: '[data-testid^="edit-credential-"]',
  credentialRowDeleteButton: '[data-testid^="delete-credential-"]',
  // Scoped under a credential row: its ⋯, whose menu holds Edit… and Delete….
  credentialRowMoreButton: '[data-testid^="credential-more-"]',
  // Delete-credential confirm dialog; its error line shows a refusal.
  confirmDeleteCredential: '[data-testid="confirm-delete-credential"]',
  confirmDeleteCredentialConfirm: '[data-testid="confirm-delete-credential-confirm"]',
  confirmDeleteCredentialError: '[data-testid="confirm-delete-credential-error"]',
  /** Edit beside a connection that uses the credential, in its delete question. */
  confirmDeleteCredentialEdit: (name: string) =>
    `[data-testid="confirm-delete-credential-users"] [data-name="${name}"] [data-testid="confirm-delete-credential-edit"]`,

  // Connect / terminal
  connectButton: (id: string) => `[data-testid="connect-button-${id}"]`,
  editConnection: (id: string) => `[data-testid="edit-connection-${id}"]`,
  terminalContainer: '[data-testid="terminal-container"]',
  failedTerminal: '[data-testid="failed-terminal"]',
  trustHostKeyButton: '[data-testid="trust-host-key-button"]',
  terminalTabClose: (id: string) => `[data-testid="close-tab-${id}"]`,

  // SCP dialog
  scpOpenButton: (connectionId: string) => `[data-testid="scp-open-${connectionId}"]`,
  scpDialog: '[data-testid="scp-dialog"]',
  scpModeUpload: '[data-testid="scp-mode-upload"]',
  scpModeDownload: '[data-testid="scp-mode-download"]',
  scpLocalPath: '[data-testid="scp-local-path"]',
  scpRemotePath: '[data-testid="scp-remote-path"]',
  scpUploadButton: '[data-testid="scp-upload"]',
  scpDownloadButton: '[data-testid="scp-download"]',
  scpStop: '[data-testid="scp-stop"]',
  scpStatus: '[data-testid="scp-status"]',
  scpError: '[data-testid="scp-error"]',
  scpLocalPathError: "#scp-local-path-error",
  // In the SCP error, when the server's key changed; `-done` once trusted.
  scpTrustHostKey: '[data-testid="scp-trust-host-key"]',
  scpTrustHostKeyDone: '[data-testid="scp-trust-host-key-done"]',

  // Port forwards
  // "Start" a forward = clicking Connect on its forward connection
  // row, so the button is the same as the generic connect button.
  /** Items of a forward row's menu (rowAction with forwardMoreButton). */
  forwardEditButton: '[data-testid^="forward-edit-"]',
  // Scoped under a forward row: its ⋯, whose menu holds Edit…, Clone… and Delete….
  forwardMoreButton: '[data-testid^="forward-more-"]',
  forwardDeleteButton: '[data-testid^="forward-delete-"]',
  addForwardButton: '[data-testid="add-forward-button"]',
  forwardRowByName: (name: string) =>
    `[data-testid^="forward-row-"][data-name="${name}"]`,
  forwardStartButton: (id: string) => `[data-testid="connect-button-${id}"]`,
  /** A forward row's name and status: a click picks it, a right-click opens its menu. */
  forwardMainByName: (name: string) => `[data-testid^="forward-row-"][data-name="${name}"] [data-testid^="forward-main-"]`,
  /** In a forward row's menu, while it is stopped, and while it runs. */
  forwardMenuConnect: '[data-testid^="forward-connect-"]',
  forwardMenuDisconnect: '[data-testid^="forward-disconnect-"]',
  forwardStopButton: (id: string) => `[data-testid="forward-stop-${id}"]`,
  forwardStatus: (id: string) => `[data-testid="forward-status-${id}"]`,
  // Within a forward's row, in its details, when its SSH server's key changed.
  forwardTrustHostKey: '[data-testid^="forward-trust-host-key-"]',

  // Git sync
  gitSyncRepoPath: '[data-testid="git-sync-repo-path"]',
  gitSyncRunButton: '[data-testid="git-sync-run"]',
  // One row per kind of item: "connections", "settings"…; its header is its first button.
  gitSyncChange: (list: string) => `[data-testid="git-sync-change"][data-name="${list}"]`,
  gitSyncDetails: '[data-testid="git-sync-details"]',
  gitSyncDetailsItem: (name: string) => `[data-testid="git-sync-details-item"][data-name="${name}"]`,
  gitSyncHistoryCommit: '[data-testid="git-sync-commit"]',
  // Within a commit's row; the two below are in its menu.
  gitSyncCommitMore: '[data-testid="git-sync-commit-more"]',
  gitSyncCommitUndo: '[data-testid="git-sync-commit-undo"]',
  gitSyncCommitRestore: '[data-testid="git-sync-commit-restore"]',
  connectionChangedSinceSync: '[data-testid="changed-since-sync"]',
  gitSyncStatus: '[data-testid="git-sync-status"]',
  gitSyncConfigure: '[data-testid="git-sync-configure"]',
  gitSyncReview: '[data-testid="git-sync-review"]',
  gitSyncIncoming: '[data-testid="git-sync-incoming"]',
  gitSyncIncomingItem: (name: string) => `[data-testid="git-sync-incoming-item"][data-name="${name}"]`,
  gitSyncIncomingThere: '[data-testid="git-sync-incoming-there"]',
  gitSyncIncomingApply: '[data-testid="git-sync-incoming-apply"]',
  gitSyncDiscard: '[data-testid="git-sync-discard"]',
  gitSyncDiscardConfirm: '[data-testid="git-sync-discard-confirm"]',
  gitSyncDiscardCancel: '[data-testid="git-sync-discard-cancel"]',
  gitSyncError: '[data-testid="git-sync-error"]',
  gitSyncPromptDialog: '[data-testid="git-sync-prompt-dialog"]',
  gitSyncPromptInput: '[data-testid="git-sync-prompt-input"]',
  gitSyncPromptSubmit: '[data-testid="git-sync-prompt-submit"]',
  gitSyncPromptError: '[data-testid="git-sync-prompt-error"]',
  gitSyncPromptRemember: '[data-testid="git-sync-prompt-remember"]',
  gitSyncPromptRememberReason: '[data-testid="git-sync-prompt-remember-reason"]',

  // Generate / install key dialogs
  generateKeyOpen: '[data-testid="generate-key-open"]',
  generateKeyDialog: '[data-testid="generate-key-dialog"]',
  generateKeyPassphrase: '[data-testid="generate-key-passphrase"]',
  generateKeyStorageCustom: '[data-testid="generate-key-storage-custom"]',
  generateKeyCustomPath: '[data-testid="generate-key-custom-path"]',
  generateKeyCustomPathError: '[data-testid="generate-key-custom-path-error"]',
  generateKeyError: '[data-testid="generate-key-error"]',
  generateKeySubmit: '[data-testid="generate-key-submit"]',
  installKeyOpen: (credentialId: string) => `[data-testid="install-key-${credentialId}"]`,
  installKeyDialog: '[data-testid="install-key-dialog"]',
  installKeyHost: '[data-testid="install-key-host"]',
  installKeyPort: '[data-testid="install-key-port"]',
  installKeyUsername: '[data-testid="install-key-username"]',
  installKeyPassword: '[data-testid="install-key-password"]',
  installKeyUsernameError: '[data-testid="install-key-username-error"]',
  installKeyPasswordError: '[data-testid="install-key-password-error"]',
  installKeySubmit: '[data-testid="install-key-submit"]',
  installKeyClose: '[data-testid="install-key-close"]',
  installKeyTrustHostKey: '[data-testid="install-key-trust-host-key"]',

  // Settings panel
  settingsPanel: '[data-testid="settings-panel"]',
  secretsStore: '[data-testid="secrets-store"]',
  secretsUnlock: '[data-testid="secrets-unlock"]',
  secretsMasterPassword: '[data-testid="secrets-master-password"]',
  secretsUseKeychain: '[data-testid="secrets-use-keychain"]',
  secretsForget: '[data-testid="secrets-forget"]',
  masterPasswordDialog: '[data-testid="master-password-dialog"]',
  masterPasswordInput: '[data-testid="master-password-password"]',
  masterPasswordConfirm: '[data-testid="master-password-confirm"]',
  masterPasswordSubmit: '[data-testid="master-password-submit"]',
  masterPasswordError: '[data-testid="master-password-password-error"]',
  masterPasswordConfirmError: '[data-testid="master-password-confirm-error"]',
  secretsUnlockDialog: '[data-testid="secrets-unlock-dialog"]',
  settingsGitSyncRepoPath: '[data-testid="settings-git-sync-repo-path"]',
  settingsGitSyncPullOnStart: '[data-testid="settings-git-sync-pull-on-start"]',
  settingsGitSyncCheck: '[data-testid="settings-git-sync-check"]',
  settingsGitSyncForgetLogins: '[data-testid="settings-git-sync-forget-logins"]',
  settingsGitSyncForgetLoginsConfirm: '[data-testid="settings-git-sync-forget-logins-dialog-confirm"]',
  settingsGitSyncLoginCount: '[data-testid="settings-git-sync-login-count"]',
  settingsGitSyncCreateRepo: '[data-testid="settings-git-sync-create-repo"]',
  settingsSavedStatus: '[data-testid="settings-saved-status"]',

  // The name in the title bar.
  titleBarBrand: '[data-testid="title-bar-brand"]',

  // Settings → About. License rows carry `data-name`.
  settingsAbout: '[data-testid="settings-about"]',
  aboutVersion: '[data-testid="about-version"]',
  aboutCheckUpdates: '[data-testid="about-check-updates"]',
  aboutUpdateStatus: '[data-testid="about-update-status"]',
  settingsUpdateCheck: '[data-testid="settings-update-check"]',
  settingsFilesShowSize: '[data-testid="settings-files-show-size"]',
  /** One of the tabs down the left of Settings. */
  settingsTypedCommandsClear: '[data-testid="settings-typed-commands-clear"]',
  typedCommandsClearConfirm: '[data-testid="typed-commands-clear-dialog-confirm"]',
  /** The rest of a command, in grey behind a terminal's cursor. */
  terminalSuggestion: '[data-testid="terminal-suggestion"]',
  settingsSearch: '[data-testid="settings-search-input"]',
  settingsResult: '[data-testid="settings-result"]',
  settingsTab: (id: "appearance" | "terminal" | "sessions" | "files" | "sync" | "security" | "shortcuts" | "about") =>
    `[data-testid="settings-tab-${id}"]`,
  aboutAuthor: '[data-testid="about-author"]',
  aboutRepositoryLink: '[data-testid="about-repository-link"]',
  aboutLicenseLink: '[data-testid="about-license-link"]',
  aboutLicensesToggle: '[data-testid="about-licenses-toggle"]',
  aboutLicensesFilter: '[data-testid="about-licenses-filter"]',
  aboutLicenseRow: '[data-testid="about-license-row"]',
  aboutLicenseRowByName: (name: string) =>
    `[data-testid="about-license-row"][data-name=${JSON.stringify(name)}]`,

  // Settings → Backups. Rows carry `data-name` (archive file name) and
  // `data-reason` (manual, automatic, before_restore), newest first.
  backupCreate: '[data-testid="backup-create"]',
  backupNotice: '[data-testid="backup-notice"]',
  backupRow: '[data-testid="backup-row"]',
  backupRowByReason: (reason: string) => `[data-testid="backup-row"][data-reason="${reason}"]`,
  // Scoped under a backup row.
  backupRestoreButton: '[data-testid="backup-restore"]',
  // Items of a backup row's right-click menu.
  backupMenuRestore: '[data-testid="backup-menu-restore"]',
  backupMenuDelete: '[data-testid="backup-menu-delete"]',
  backupDeleteConfirm: '[data-testid="backup-delete-dialog-confirm"]',
  backupRestoreConfirm: '[data-testid="backup-restore-dialog-confirm"]',
  backupRestoreDialog: '[data-testid="backup-restore-dialog"]',
  restorePreview: '[data-testid="restore-preview"]',
  restorePreviewItem: (name: string, change: string) =>
    `[data-testid="restore-preview-item"][data-name="${name}"][data-change="${change}"]`,
  restorePreviewRestore: '[data-testid="restore-preview-restore"]',
  restorePreviewSecretsUnreadable: '[data-testid="restore-preview-secrets-unreadable"]',

  // The Run panel. Host checkboxes and result cards carry
  // `data-name` (the connection's name); results also carry
  // `data-status` (running, success, error, cancelled) and `data-exit-code`.
  // "Run…": the side panel.
  runPanel: '[data-testid="run-panel"]',
  runHistoryButton: '[data-testid="run-history-button"]',
  runHistory: '[data-testid="run-history"]',
  runHistoryRowByName: (name: string) => `[data-testid="run-history-row"][data-name="${name}"]`,
  runHistoryRow: '[data-testid="run-history-row"]',
  runHistoryCommand: '[data-testid="run-history-command"]',
  runHistoryTerminal: '[data-testid="run-history-terminal"]',
  runHistoryBack: '[data-testid="run-history-back"]',
  runHistoryAgain: '[data-testid="run-history-again"]',
  runHistoryReplaceConfirm: '[data-testid="run-history-replace-dialog-confirm"]',
  runHistoryDelete: '[data-testid="run-history-delete"]',
  // Items of a run history row's menu (right-click or Shift+F10 on the row).
  runHistoryRowDelete: '[data-testid="run-history-row-delete"]',
  runHistoryDeleteConfirm: '[data-testid="run-history-delete-dialog-confirm"]',
  runHistoryClear: '[data-testid="run-history-clear"]',
  runHistoryClearConfirm: '[data-testid="run-history-clear-dialog-confirm"]',
  runWhat: '[data-testid="run-what"]',
  runWhereTerminal: '[data-testid="run-where-terminal"]',
  runWhereTyped: '[data-testid="run-where-typed"]',
  runWhereResults: '[data-testid="run-where-results"]',
  runCloseOnSuccess: '[data-testid="run-close-on-success"]',
  commandBody: '[data-testid="command-body"]',
  /** Under the command: a snippet, or a command run before. */
  commandSuggestion: (command: string) => `[data-testid="command-suggestion"][data-name="${command}"]`,
  commandSaveSnippet: '[data-testid="command-save-snippet"]',
  commandSaveName: '[data-testid="command-save-name"]',
  commandSaveSubmit: '[data-testid="command-save-submit"]',
  commandSaved: '[data-testid="command-saved"]',
  /** Over the results of a run of the command: the text that run sent. */
  commandRan: '[data-testid="command-ran"]',
  // The Run panel's Run and Cancel row, which a run brings to the panel's top.
  runRow: '[data-testid="run-row"]',
  // "Discard unsaved changes?" for the connection form.
  connectionDiscard: '[data-testid="connection-discard"]',
  connectionDiscardConfirm: '[data-testid="connection-discard-confirm"]',
  scriptHostByName: (name: string) => `[data-testid="script-host"][data-name="${name}"]`,
  scriptHostsAll: '[data-testid="script-hosts-all"]',
  scriptHostsTag: '[data-testid="script-hosts-tag"]',
  scriptHostsFolder: '[data-testid="script-hosts-folder"]',
  scriptHostsTagItem: (tag: string) =>
    `//*[@data-testid="script-hosts-tag-item"][starts-with(normalize-space(), "${tag}")]`,
  scriptHostsFolderItem: (path: string) =>
    `//*[@data-testid="script-hosts-folder-item"][starts-with(normalize-space(), "${path}")]`,
  // The picked snippet's platform badge, when it has an interpreter.
  scriptPlatform: '[data-testid="script-platform"]',
  scriptRunArea: '[data-testid="script-run-area"]',
  scriptRun: '[data-testid="script-run"]',
  scriptRunHosts: '[data-testid="script-run-hosts"]',
  scriptCancel: '[data-testid="script-cancel"]',
  scriptResultByName: (name: string) => `[data-testid="script-result"][data-name="${name}"]`,
  // Scoped under a result card.
  scriptResultStdout: '[data-testid="script-result-stdout"]',
  scriptResultStderr: '[data-testid="script-result-stderr"]',
  // Within a result card, when that host's key changed.
  scriptResultTrustHostKey: '[data-testid="script-result-trust-host-key"]',

  // Layout toggle (list / tile / tags)
  layoutToggleList: '[data-testid="layout-toggle-list"]',
  layoutToggleTile: '[data-testid="layout-toggle-tile"]',
  viewOptions: '[data-testid="view-options"]',
  showAddresses: '[data-testid="show-addresses"]',
  connectionDetails: '[data-testid^="connection-details-"]',
  connectionTooltip: '[data-testid="connection-tooltip"]',
  // Scoped under a connection row: its details' triangle, and the details it opens.
  connectionExpand: '[data-testid^="connection-expand-"]',
  connectionDetailsOpen: '[data-testid^="connection-info-"]',
  itemSizeOption: (size: "compact" | "normal" | "large") => `[data-testid="item-size-${size}"]`,
  forwardMain: '[data-testid^="forward-main-"]',

  // The tag filter beside the search box, and what can be done with the tag picked.
  connectionsTagFilter: '[data-testid="connections-tag-filter"]',
  tagBar: '[data-testid="tag-bar"]',
  tagConnectAll: '[data-testid="tag-connect-all"]',
  tagScpAll: '[data-testid="tag-scp-all"]',
  tagMore: '[data-testid="tag-more"]',
  tagMenuItem: (action: string) => `[data-testid="tag-menu-${action}"]`,
  tagActionHosts: '[data-testid="tag-action-hosts"]',
  selectionBar: '[data-testid="connection-selection-bar"]',
  selectionActions: '[data-testid="selection-actions"]',
  selectionMenuItem: (action: string) => `[data-testid="selection-menu-${action}"]`,
  folderMenuItem: (action: string) => `[data-testid="folder-menu-${action}"]`,
  selectionClear: '[data-testid="selection-clear"]',
  tagActionHostOpen: '[data-testid="tag-action-host-open"]',
  tagActionTooMany: '[data-testid="tag-action-too-many"]',
  bulkEditDialog: '[data-testid="bulk-edit-dialog"]',
  bulkChange: (field: string) => `[data-testid="bulk-change-${field}"]`,
  bulkEditSave: '[data-testid="bulk-edit-save"]',
  bulkTagsError: '[data-testid="bulk-tags-error"]',
  bulkEditDiscard: '[data-testid="bulk-edit-discard"]',
  bulkEditDiscardConfirm: '[data-testid="bulk-edit-discard-confirm"]',
  bulkEditDiscardCancel: '[data-testid="bulk-edit-discard-cancel"]',
  tagColorDialog: '[data-testid="tag-color-dialog"]',
  tagColorSwatch: (color: string) => `[data-testid="tag-color-dialog"] button[role="radio"][aria-label="${color}"]`,
  tagColorConfirm: '[data-testid="tag-color-dialog-confirm"]',
  tagActionHost: (name: string) => `[data-testid="tag-action-hosts"] li[data-name="${name}"] button[role="checkbox"]`,

  // Bulk SCP dialog
  bulkScpDialog: '[data-testid="bulk-scp-dialog"]',
  bulkScpModeUpload: '[data-testid="bulk-scp-mode-upload"]',
  bulkScpModeDownload: '[data-testid="bulk-scp-mode-download"]',
  bulkScpLocalPath: '[data-testid="bulk-scp-local-path"]',
  bulkScpRemotePath: '[data-testid="bulk-scp-remote-path"]',
  bulkScpStart: '[data-testid="bulk-scp-start"]',
  bulkScpStop: '[data-testid="bulk-scp-stop"]',
  bulkScpProgress: '[data-testid="bulk-scp-progress"]',
  bulkScpRow: (connectionId: string) =>
    `[data-testid="bulk-scp-row-${connectionId}"]`,
  bulkScpTrustHostKey: (connectionId: string) =>
    `[data-testid="bulk-scp-trust-host-key-${connectionId}"]`,
  bulkScpSummary: '[data-testid="bulk-scp-summary"]',

  // Tag-action confirm dialog (Connect-all / SCP-all gate)
  confirmTagAction: '[data-testid="confirm-tag-action"]',
  confirmTagActionConfirm: '[data-testid="confirm-tag-action-confirm"]',
  undoDeleteToast: '[data-testid="undo-delete-toast"]',
  undoDelete: '[data-testid="undo-delete"]',
  undoDeleteDismiss: '[data-testid="undo-delete-dismiss"]',
  confirmTagActionCancel: '[data-testid="confirm-tag-action-cancel"]',

  // Load-error banners (shown instead of an empty list when a load fails)
  connectionsLoadError: '[data-testid="connections-load-error"]',
  connectionsLoadErrorRetry: '[data-testid="connections-load-error-retry"]',
  credentialsLoadError: '[data-testid="credentials-load-error"]',
  credentialsLoadErrorRetry: '[data-testid="credentials-load-error-retry"]',
  settingsLoadError: '[data-testid="settings-load-error"]',
  settingsLoadErrorRetry: '[data-testid="settings-load-error-retry"]',
  snippetsLoadError: '[data-testid="snippets-load-error"]',

  // Each roadmap stream appends its selectors under its own anchor.
  // roadmap:auth
  credentialFormKindAgent: '[data-testid="credential-form-kind-agent"]',
  credentialFormAgentHint: '[data-testid="credential-form-agent-hint"]',
  /** The "Use one key" select; its options carry `data-name` = "<comment> (<type>)". */
  credentialFormAgentKey: '[data-testid="credential-form-agent-key"]',
  credentialFormAgentKeyRefresh: '[data-testid="credential-form-agent-key-refresh"]',
  credentialFormAgentKeyFingerprint: '[data-testid="credential-form-agent-key-fingerprint"]',
  credentialFormAgentKeyChoice: '[data-testid="credential-form-agent-key-choice"]',
  credentialFormAgentKeyError: '[data-testid="credential-form-agent-key-error"]',
  credentialFormAgentKeyListError: '[data-testid="credential-form-agent-key-list-error"]',
  credentialFormAgentKeyEmpty: '[data-testid="credential-form-agent-key-empty"]',
  connectionFormAgentForwarding: '[data-testid="connection-form-agent-forwarding"]',
  // Scoped under a connection row (see connectionRowByName).
  connectionRowEditButton: '[data-testid^="edit-connection-"]',
  authPrompt: '[data-testid="auth-prompt"]',
  authPromptInput: (index: number) => `[data-testid="auth-prompt-input-${index}"]`,
  authPromptSubmit: '[data-testid="auth-prompt-submit"]',
  authPromptCancel: '[data-testid="auth-prompt-cancel"]',
  authPromptReconnecting: '[data-testid="auth-prompt-reconnecting"]',
  authPromptRefused: '[data-testid="auth-prompt-refused"]',
  navTerminalsWaiting: '[data-testid="nav-terminals-waiting"]',
  terminalTabPromptWaiting: '[data-testid="terminal-tab-prompt-waiting"]',
  terminalNewMenu: '[data-testid="terminal-new-menu"]',
  terminalNewTab: '[data-testid="terminal-new-tab"]',
  settingsShortcuts: '[data-testid="settings-shortcuts"]',
  terminalNewSplitRight: '[data-testid="terminal-new-split-right"]',
  terminalNewSplitDown: '[data-testid="terminal-new-split-down"]',
  terminalSplitSeparator: '[data-testid="terminal-split-separator"]',
  /** One pane of a tab, placed over its slot of the layout; carries `data-session-id`. */
  terminalPane: '[data-testid="terminal-pane"]',
  /** The strip over each pane of a split: its name and its close button. */
  terminalPaneHeader: '[data-testid="terminal-pane-header"]',
  terminalPaneClose: (sessionId: string) =>
    `[data-testid="terminal-pane"][data-session-id="${sessionId}"] [data-testid="terminal-pane-close"]`,
  /** One pane's header: its right-click opens the pane's menu. */
  terminalPaneHeaderOf: (sessionId: string) =>
    `[data-testid="terminal-pane"][data-session-id="${sessionId}"] [data-testid="terminal-pane-header"]`,
  /** In a pane's header: shows that pane alone, and every pane again. */
  terminalPaneMaximize: (sessionId: string) =>
    `[data-testid="terminal-pane"][data-session-id="${sessionId}"] [data-testid="terminal-pane-maximize"]`,
  /** In a pane's header: moves that pane alone to another window. */
  terminalPaneMove: (sessionId: string) =>
    `[data-testid="terminal-pane"][data-session-id="${sessionId}"] [data-testid="terminal-pane-move"]`,
  /** In the "+" menu: pick saved connections to open as a broadcast group. */
  terminalNewBroadcastGroup: '[data-testid="terminal-new-broadcast-group"]',
  /** The picker's button that opens the ticked connections as a broadcast group. */
  connectPickerOpenGroup: '[data-testid="connect-picker-open-group"]',
  /** The tab bar's button that moves the tab on screen to another window. */
  terminalMoveTab: '[data-testid="terminal-move-tab"]',
  connectPickerTicked: '[data-testid="connect-picker-picked"]',
  connectPickerRecent: '[role="listbox"] [role="group"][aria-label="Recent"] [role="option"]',
  connectionsTypeFilter: '[data-testid="connections-type-filter"]',
  connectPickerInput: '[data-testid="connect-picker-input"]',
  // roadmap:resilience
  // The status view of a shell that lost its connection (phase: waiting | stopped).
  reconnectStatus: '[data-testid="failed-terminal"][data-reconnect-phase]',
  /** The bar along the top of a pane whose shell ended by itself: Reconnect and Close terminal. */
  endedTerminal: '[data-testid="failed-terminal"][data-ended]',
  reconnectStatusPhase: (phase: "waiting" | "stopped") =>
    `[data-testid="failed-terminal"][data-reconnect-phase="${phase}"]`,
  reconnectCancelButton: '[data-testid="reconnect-cancel-button"]',
  failedTerminalRetry: '[data-testid="failed-terminal-retry"]',
  failedTerminalDismiss: '[data-testid="failed-terminal-dismiss"]',
  failedTerminalEdit: '[data-testid="failed-terminal-edit"]',
  connectionFormKeepalive: '[data-testid="connection-form-keepalive"]',
  connectionFormEnvAdd: '[data-testid="connection-form-env-add"]',
  connectionFormEnvName: '[data-testid="connection-form-env-name"]',
  connectionFormEnvValue: '[data-testid="connection-form-env-value"]',
  connectionFormEnvError: '[data-testid="connection-form-env-error"]',
  connectionFormKeepaliveError: '#keepalive_interval-error',
  connectionFormAutoReconnect: '[data-testid="connection-form-auto-reconnect"]',
  connectionFormLogSession: '[data-testid="connection-form-log-session"]',
  settingsKeepaliveInterval: '[data-testid="settings-keepalive-interval"]',
  settingsAutoReconnect: '[data-testid="settings-auto-reconnect"]',
  settingsReconnectMaxAttempts: '[data-testid="settings-reconnect-max-attempts"]',
  settingsSessionLogEnabled: '[data-testid="settings-session-log-enabled"]',
  settingsCloseOnExit: '[data-testid="settings-close-on-exit"]',
  settingsSessionLogDir: '[data-testid="settings-session-log-dir"]',
  settingsHighlightWord: '[data-testid="settings-highlight-word"]',
  settingsHighlightAdd: '[data-testid="settings-highlight-add"]',
  settingsHighlightError: '[data-testid="settings-highlight-error"]',
  settingsHighlightRule: '[data-testid="settings-highlight-rule"]',
  settingsHighlightRemove: '[data-testid="settings-highlight-remove"]',
  settingsHighlightDefaults: '[data-testid="settings-highlight-defaults"]',
  settingsHighlightTimestamps: '[data-testid="settings-highlight-timestamps"]',
  navTerminals: '[data-testid="nav-terminals"]',
  // Whichever terminal tab comes first; its id is generated.
  terminalTabCloseAny: '[data-testid^="close-tab-"]',
  confirmClosePane: '[data-testid="confirm-close-pane"]',
  confirmClosePaneConfirm: '[data-testid="confirm-close-pane-confirm"]',
  confirmClosePaneCancel: '[data-testid="confirm-close-pane-cancel"]',
  // The title bar's close button (Windows / Linux) and what it asks.
  windowClose: '[data-testid="window-close"]',
  confirmCloseWindow: '[data-testid="confirm-close-window"]',
  confirmCloseWindowCancel: '[data-testid="confirm-close-window-cancel"]',
  // roadmap:forwards
  connectionFormKindRemoteForward: 'Remote forward (-R)',
  connectionFormKindDynamicForward: 'Dynamic forward (-D)',
  connectionFormRemotePort: '[data-testid="connection-form-remote-port"]',
  connectionFormLoginCommand: '[data-testid="connection-form-login-command"]',
  connectionFormLoginTmux: '[data-testid="connection-form-login-tmux"]',
  connectionFormRemotePath: '[data-testid="connection-form-remote-path"]',
  connectionFormSocksPort: '[data-testid="connection-form-socks-port"]',
  confirmStopForwardConfirm: '[data-testid="confirm-stop-forward-confirm"]',
  confirmDeleteConnection: '[data-testid="confirm-delete-connection"]',
  confirmDeleteConnectionConfirm: '[data-testid="confirm-delete-connection-confirm"]',
  confirmDeleteConnectionCancel: '[data-testid="confirm-delete-connection-cancel"]',
  // roadmap:sftp
  navFiles: '[data-testid="nav-files"]',
  connectionBrowse: '[data-testid^="connection-browse-"]',
  browseFilesButton: '[data-testid^="browse-files-"]',
  // The same menu's "Run…".
  runCommandButton: '[data-testid^="run-command-"]',
  filesConnectionSelect: '[data-testid="files-connection-select"]',
  filesStatus: '[data-testid="files-status"]',
  filesConnectError: '[data-testid="files-connect-error"]',
  filesTrustHostKey: '[data-testid="files-trust-host-key"]',
  filesDisconnect: '[data-testid="files-disconnect"]',
  filesOpenShell: '[data-testid="files-open-shell"]',
  terminalTabBrowse: '[data-testid="terminal-tab-browse"]',
  /** A tab's Move to new window / Move back to the main window. */
  terminalTabMove: '[data-testid="terminal-tab-move"]',
  terminalTabCommandFinished: '[data-testid="terminal-tab-command-finished"]',
  filesPane: (side: "local" | "remote") => `[data-testid="files-pane-${side}"]`,
  filesPath: (side: "local" | "remote") => `[data-testid="files-path-${side}"]`,
  /** In the Remote pane's header while it is alone: brings this computer's pane back. */
  filesShowLocal: '[data-testid="files-show-local"]',
  /** In the Local pane's header: hides it. */
  filesHideLocal: '[data-testid="files-hide-local"]',
  /** Between the two panes: dragged, moved with the arrow keys, double-clicked for half and half. */
  filesSplitSeparator: '[data-testid="files-split-separator"]',
  /** The server pane's Upload… button ("Upload files…"), shown when it is alone. */
  filesUploadHere: '[data-testid="files-upload-here"]',
  /** The server pane's Folder… button ("Upload a folder…"), shown when it is alone. */
  filesUploadFolderHere: '[data-testid="files-upload-folder-here"]',
  /** The parent folder's row, at the top of the list. */
  filesUp: (side: "local" | "remote") => `[data-testid="files-up-${side}"]`,
  /** Under the pane's title: where its files are (`user@host:port` for the server). */
  filesSubtitle: (side: "local" | "remote") => `[data-testid="files-subtitle-${side}"]`,
  filesList: (side: "local" | "remote") => `[data-testid="files-list-${side}"]`,
  filesRefresh: (side: "local" | "remote") => `[data-testid="files-refresh-${side}"]`,
  /** The rectangle a drag over the rows draws; hidden when none is being dragged. */
  filesBand: (side: "local" | "remote") => `[data-testid="files-band-${side}"]`,
  filesMkdir: (side: "local" | "remote") => `[data-testid="files-mkdir-${side}"]`,
  /** The open folder's menu, from a right-click beside the rows. */
  filesFolderMenuRefresh: '[data-testid="files-folder-menu-refresh"]',
  filesFolderMenuUpload: '[data-testid="files-folder-menu-upload"]',
  filesFolderMenuUploadFolder: '[data-testid="files-folder-menu-upload-folder"]',
  filesFolderMenuHidden: '[data-testid="files-folder-menu-hidden"]',
  filesFolderMenuMkfile: '[data-testid="files-folder-menu-mkfile"]',
  filesFolderMenuMkdir: '[data-testid="files-folder-menu-mkdir"]',
  filesMkfile: (side: "local" | "remote") => `[data-testid="files-mkfile-${side}"]`,
  filesRename: (side: "local" | "remote") => `[data-testid="files-rename-${side}"]`,
  filesChmod: (side: "local" | "remote") => `[data-testid="files-chmod-${side}"]`,
  filesDelete: (side: "local" | "remote") => `[data-testid="files-delete-${side}"]`,
  filesTransfer: (side: "local" | "remote") => `[data-testid="files-transfer-${side}"]`,
  filesFilter: (side: "local" | "remote") => `[data-testid="files-filter-${side}"]`,
  filesHidden: (side: "local" | "remote") => `[data-testid="files-hidden-${side}"]`,
  filesSort: (column: "name" | "size" | "modified", side: "local" | "remote") =>
    `[data-testid="files-sort-${column}-${side}"]`,
  fileRow: (side: "local" | "remote", name: string) =>
    `[data-testid="files-pane-${side}"] [data-testid="file-row"][data-name="${name}"]`,
  /** A row's Size cell: a file's size, or a folder's once added up. */
  fileRowSize: (side: "local" | "remote", name: string) =>
    `[data-testid="files-pane-${side}"] [data-testid="file-row"][data-name="${name}"] [data-testid="file-size"]`,
  filesEdit: '[data-testid="files-edit"]',
  filesNameInput: '[data-testid="files-name-input"]',
  filesNameSubmit: '[data-testid="files-name-submit"]',
  /** In the row being renamed, where its name was. Enter applies, Escape puts it back. */
  filesRenameInput: '[data-testid="files-rename-input"]',
  filesRenameError: '[data-testid="files-rename-error"]',
  /** In the row whose permissions are changed, where its mode was. */
  filesChmodInput: '[data-testid="files-chmod-input"]',
  filesChmodError: '[data-testid="files-chmod-error"]',
  filesDeleteConfirm: '[data-testid="files-delete-confirm-confirm"]',
  filesDeleteCancel: '[data-testid="files-delete-confirm-cancel"]',
  filesDeleteError: '[data-testid="files-delete-confirm-error"]',
  filesConflict: '[data-testid="files-conflict"]',
  filesConflictSkip: '[data-testid="files-conflict-skip"]',
  filesConflictKeepBoth: '[data-testid="files-conflict-keep-both"]',
  filesConflictAddMissing: '[data-testid="files-conflict-add-missing"]',
  filesConflictReplaceChanged: '[data-testid="files-conflict-replace-changed"]',
  filesConflictReplace: '[data-testid="files-conflict-replace"]',
  filesConflictForOthers: '[data-testid="files-conflict-for-others"]',
  filesTransferRetry: '[data-testid="files-transfer-retry"]',
  filesError: (side: "local" | "remote") => `[data-testid="files-error-${side}"]`,
  /** On a refusal to open another folder, in place of Retry. */
  filesErrorDismiss: (side: "local" | "remote") => `[data-testid="files-error-${side}-dismiss"]`,
  filesErrorRetry: (side: "local" | "remote") => `[data-testid="files-error-${side}-retry"]`,
  /** A transfer row's bar; `aria-valuenow` is its percentage. */
  filesTransferProgress: (name: string) =>
    `[data-testid="files-transfer"][data-name="${name}"] [data-testid="files-transfer-progress"]`,
  filesTransferRow: (name: string, status?: string) =>
    `[data-testid="files-transfer"][data-name="${name}"]${status ? `[data-status="${status}"]` : ""}`,
  filesTransferCancel: '[data-testid="files-transfer-cancel"]',
  /** A transfer row's menu (right-click, or Shift+F10 on one of its buttons): its buttons again. */
  filesTransferMenuRetry: '[data-testid="files-transfer-menu-retry"]',
  filesTransferMenuCancel: '[data-testid="files-transfer-menu-cancel"]',
  filesTransferMenuDismiss: '[data-testid="files-transfer-menu-dismiss"]',
  filesEditPanel: '[data-testid="files-edit-panel"]',
  filesEditSave: '[data-testid="files-edit-save"]',
  /** The edit panel's text box: the file's text, edited in the panel. */
  filesEditText: '[data-testid="files-edit-text"]',
  filesEditOpenEditor: '[data-testid="files-edit-open-editor"]',
  filesEditClose: '[data-testid="files-edit-close"]',
  filesEditStatus: '[data-testid="files-edit-status"]',
  filesEditConflict: '[data-testid="files-edit-conflict"]',
  filesEditConflictConfirm: '[data-testid="files-edit-conflict-confirm"]',
  filesEditConflictCancel: '[data-testid="files-edit-conflict-cancel"]',
  filesEditDiscardCancel: '[data-testid="files-edit-discard-cancel"]',
  filesFooter: (side: "local" | "remote") => `[data-testid="files-footer-${side}"]`,
  // roadmap:snippets
  navSnippets: '[data-testid="nav-snippets"]',
  addSnippetButton: '[data-testid="add-snippet-button"]',
  snippetForm: '[data-testid="snippet-form"]',
  snippetFormName: '[data-testid="snippet-form-name"]',
  snippetFormRunsWith: '[data-testid="snippet-form-runs-with"]',
  snippetFormPlatformWindows: '[data-testid="snippet-form-platform-windows"]',
  snippetFormInterpreter: '[data-testid="snippet-form-interpreter"]',
  snippetFormCancel: '[data-testid="snippet-form-cancel"]',
  snippetFormCommand: '[data-testid="snippet-form-command"]',
  snippetFormTags: "#snippet-tags",
  snippetFormVariables: '[data-testid="snippet-form-variables"]',
  snippetFormGitSyncNotice: '[data-testid="snippet-form-git-sync-notice"]',
  snippetFormSubmit: '[data-testid="snippet-form-submit"]',
  shellLintFinding: '[data-testid="shell-lint-finding"]',
  shellLintRule: '[data-testid="shell-lint-rule"]',
  snippetFormError: '[data-testid="snippet-form-error"]',
  snippetFormNameError: "#snippet-name-error",
  snippetRowByName: (name: string) => `[data-testid="snippet-row"][data-name="${name}"]`,
  // Scoped under a snippet row.
  snippetRowPaste: '[data-testid="snippet-row-paste"]',
  snippetRowEdit: '[data-testid="snippet-row-edit"]',
  snippetRowDelete: '[data-testid="snippet-row-delete"]',
  snippetRowMore: '[data-testid="snippet-row-more"]',
  snippetDeleteConfirm: '[data-testid="snippet-delete-dialog-confirm"]',
  snippetPalette: '[data-testid="snippet-palette"]',
  snippetPaletteTarget: '[data-testid="snippet-palette-target"]',
  snippetPaletteSearch: '[data-testid="snippet-palette-search"]',
  snippetPaletteError: '[data-testid="snippet-palette-error"]',
  snippetPaletteOptionByName: (name: string) =>
    `[data-testid="snippet-palette-option"][data-name="${name}"]`,
  snippetVariable: '[data-testid="snippet-variable"]',
  snippetVariableByName: (name: string) => `[data-testid="snippet-variable"][data-name="${name}"]`,
  snippetVariablesPreview: '[data-testid="snippet-variables-preview"]',
  snippetVariablesSubmit: '[data-testid="snippet-variables-submit"]',
  snippetDiscardCancel: '[data-testid="snippet-discard-cancel"]',
  snippetDiscardConfirm: '[data-testid="snippet-discard-confirm"]',
  terminalTabByName: (name: string) => `[role="tab"][aria-label^="Terminal ${name}"]`,
  terminalSplitRight: '//*[@role="menuitem"][contains(., "Split right")]',
  connectPickerOption: (name: string) => `[role="option"][data-name="${name}"]`,
  // roadmap:import
  importConfigButton: '[data-testid="import-config-button"]',
  importMenuSshConfig: '[data-testid="import-menu-ssh-config"]',
  importMenuJson: '[data-testid="import-menu-json"]',
  importMenuExport: '[data-testid="import-menu-export"]',
  exportConnectionsDialog: '[data-testid="export-connections-dialog"]',
  exportSave: '[data-testid="export-save"]',
  exportCopy: '[data-testid="export-copy"]',
  exportResult: '[data-testid="export-result"]',
  importConnectionsDialog: '[data-testid="import-connections-dialog"]',
  importConnectionsText: '[data-testid="import-connections-text"]',
  importConnectionsRead: '[data-testid="import-connections-read"]',
  importConnectionsConfirm: '[data-testid="import-connections-confirm"]',
  importConnectionsCount: '[data-testid="import-connections-count"]',
  importConnectionsResult: '[data-testid="import-connections-result"]',
  importConnectionsAction: (index: number) => `[data-testid="import-connections-action-${index}"]`,
  importDialog: '[data-testid="import-dialog"]',
  importPath: '[data-testid="import-path"]',
  importSource: (source: string) => `[data-testid="import-source-${source}"]`,
  importPasswords: '[data-testid="import-passwords"]',
  importLoad: '[data-testid="import-load"]',
  importPathError: '[data-testid="import-path-error"]',
  importFiles: '[data-testid="import-files"]',
  importConfirm: '[data-testid="import-confirm"]',
  importClose: '[data-testid="import-close"]',
  importResult: '[data-testid="import-result"]',
  importNothing: '[data-testid="import-nothing"]',
  importLoadError: '[data-testid="import-load-error"]',
  importSelectAll: '[data-testid="import-select-all"]',
  /** Above the list: how many rows are ticked, of how many. */
  importPicked: '[data-testid="import-picked"]',
  importNotice: '[data-testid="import-notice"]',
  importItems: '[data-testid="import-item"]',
  importItem: (name: string) => `[data-testid="import-item"][data-name="${name}"]`,
  // Scoped under an import item.
  importItemCheckbox: '[data-testid="import-item-checkbox"]',
  importSkip: (name: string) => `[data-testid="import-skip"][data-name="${name}"]`,
  // roadmap:terminal-ux
  terminalContainerBySession: (id: string) =>
    `[data-testid="terminal-container"][data-session-id="${id}"]`,
  terminalSearch: '[data-testid="terminal-search"]',
  terminalSearchInput: '[data-testid="terminal-search-input"]',
  terminalSearchStatus: '[data-testid="terminal-search-status"]',
  terminalSearchPrevious: '[data-testid="terminal-search-previous"]',
  terminalSearchNext: '[data-testid="terminal-search-next"]',
  terminalSearchClose: '[data-testid="terminal-search-close"]',
  terminalLinkHint: '[data-testid="terminal-link-hint"]',
  terminalLinkConfirm: '[data-testid="terminal-link-confirm"]',
  terminalLinkConfirmCancel: '[data-testid="terminal-link-confirm-cancel"]',
  terminalLinkConfirmHost: '[data-testid="terminal-link-confirm-host"]',
  terminalLinkConfirmUrl: '[data-testid="terminal-link-confirm-url"]',
  broadcastToggle: '[data-testid="broadcast-toggle"]',
  /** The arrow beside it, and the open tabs it lists. */
  broadcastPick: '[data-testid="broadcast-pick"]',
  broadcastPickTab: (name: string) => `[data-testid="broadcast-pick-tab"][data-name="${name}"]`,
  /** Heads the list while no group is ticked yet: a broadcast takes two panes. */
  broadcastPickHint: '[data-testid="broadcast-pick-hint"]',
  broadcastPickAll: '[data-testid="broadcast-pick-all"]',
  broadcastPickNone: '[data-testid="broadcast-pick-none"]',
  /** In the same list, on a tab outside the groups that are on: a group beside them, this tab ticked. */
  broadcastPickAnother: '[data-testid="broadcast-pick-another"]',
  /** In the same list: pick saved connections to open as a new group. */
  broadcastPickSaved: '[data-testid="broadcast-pick-saved"]',
  /** In the same list, while the tab on screen is in a group: open saved connections into it. */
  broadcastAddSaved: '[data-testid="broadcast-add-saved"]',
  broadcastIndicator: '[data-testid="broadcast-indicator"]',
  broadcastSkipped: '[data-testid="broadcast-skipped"]',
  terminalTabBroadcast: '[data-testid="terminal-tab-broadcast"]',
  terminalTabDuplicate: '[data-testid="terminal-tab-duplicate"]',
  terminalTabSelectAll: '[data-testid="terminal-tab-select-all"]',
  terminalTabCopyOutput: '[data-testid="terminal-tab-copy-output"]',
  // Scoped under a connection row (see connectionRowByName).
  connectionCommandFinished: '[data-testid^="connection-command-finished-"]',
  terminalTabSaveOutput: '[data-testid="terminal-tab-save-output"]',
  /** A right-click inside a terminal: its menu. */
  terminalScreenOf: (sessionId: string) =>
    `[data-testid="terminal-pane"][data-session-id="${sessionId}"] .xterm-screen`,
  terminalMenuCopy: '[data-testid="terminal-menu-copy"]',
  terminalMenuPaste: '[data-testid="terminal-menu-paste"]',
  terminalMenuSelectAll: '[data-testid="terminal-menu-select-all"]',
  terminalMenuCopyOutput: '[data-testid="terminal-menu-copy-output"]',
  terminalMenuCopyCommand: '[data-testid="terminal-menu-copy-command"]',
  terminalMenuSaveOutput: '[data-testid="terminal-menu-save-output"]',
  terminalMenuFind: '[data-testid="terminal-menu-find"]',
  /** In a split, the pane header's buttons in its menu: Maximize pane (or Show every pane), Move, Close pane. */
  terminalMenuMaximize: '[data-testid="terminal-menu-maximize"]',
  terminalMenuMove: '[data-testid="terminal-menu-move"]',
  terminalMenuClosePane: '[data-testid="terminal-menu-close-pane"]',
  terminalTabBroadcastAll: '[data-testid="terminal-tab-broadcast-all"]',
  terminalTabBroadcastTag: '[data-testid="terminal-tab-broadcast-tag"]',
  terminalTabBroadcastStop: '[data-testid="terminal-tab-broadcast-stop"]',
  settingsTerminalFontSize: '[data-testid="settings-terminal-font-size"]',
  settingsTerminalColorScheme: '[data-testid="settings-terminal-color-scheme"]',
  settingsTerminalPreview: '[data-testid="settings-terminal-preview"]',
  connectionFormFontFamily: '[data-testid="connection-form-font-family"]',
  connectionFormFontSize: '[data-testid="connection-form-font-size"]',
  connectionFormColorScheme: '[data-testid="connection-form-color-scheme"]',
  connectionFormColorSchemeError: '[data-testid="connection-form-color-scheme-error"]',
  // roadmap:folders
  layoutToggleFolders: '[data-testid="layout-toggle-folders"]',
  folderTree: '[data-testid="folder-tree"]',
  folderRow: (path: string) => `[data-testid="folder-row"][data-name="${path}"]`,
  folderNoFolder: '[data-testid="folder-no-folder"]',
  // Scoped under a folder row (see folderRow).
  folderCount: '[data-testid="folder-count"]',
  folderRename: '[data-testid="folder-rename"]',
  folderDelete: '[data-testid="folder-delete"]',
  // Scoped under a connection row (see connectionRowByName).
  connectionRowConnectButton: '[data-testid^="connect-button-"]',
  folderMoveMenuItem: '//*[@role="menuitem"][contains(., "Move to folder")]',
  folderRenameMenuItem: '//*[@role="menuitem"][contains(., "Rename folder")]',
  folderDragChip: '[data-testid="folder-drag-chip"]',
  folderMoveError: '[data-testid="folder-move-error"]',
  folderMoveDialog: '[data-testid="folder-move-dialog"]',
  folderMoveInput: '[data-testid="folder-move-input"]',
  folderMoveSubmit: '[data-testid="folder-move-submit"]',
  folderPickerToggle: '[data-testid="folder-picker-toggle"]',
  folderRenameDialog: '[data-testid="folder-rename-dialog"]',
  folderRenameInput: '[data-testid="folder-rename-input"]',
  folderRenameSubmit: '[data-testid="folder-rename-submit"]',
  folderRenameError: '[data-testid="folder-rename-error"]',
  folderRenamePreview: '[data-testid="folder-rename-preview"]',
  folderDeleteDialog: '[data-testid="folder-delete-dialog"]',
  folderDeleteContents: '[data-testid="folder-delete-contents"]',
  folderDeleteConfirm: '[data-testid="folder-delete-dialog-confirm"]',
  connectionFormFolder: '[data-testid="connection-form-folder"]',
  connectionFormFolderError: '[data-testid="connection-form-folder-error"]',
  folderPickerOption: (path: string) => `[data-testid="folder-picker-option"][data-name="${path}"]`,
} as const;
