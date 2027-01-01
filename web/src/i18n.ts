import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { RevisionItem } from './types';

export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'rss-mcp-locale';

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    // ignore storage errors
  }
  const langs =
    typeof navigator !== 'undefined'
      ? navigator.languages?.length
        ? navigator.languages
        : [navigator.language]
      : [];
  for (const lang of langs) {
    if (lang && lang.toLowerCase().startsWith('zh')) return 'zh';
  }
  return 'en';
}

let currentLocale: Locale = detectInitialLocale();
const listeners = new Set<() => void>();

function applyHtmlLang(locale: Locale) {
  const doc = (globalThis as { document?: { documentElement: { lang: string } } }).document;
  if (doc) {
    doc.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  }
}

applyHtmlLang(currentLocale);

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  if (locale === currentLocale) return;
  currentLocale = locale;
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // ignore storage errors
  }
  applyHtmlLang(locale);
  for (const fn of listeners) fn();
}

export function toggleLocale(): Locale {
  const next: Locale = currentLocale === 'zh' ? 'en' : 'zh';
  setLocale(next);
  return next;
}

export class LocaleController implements ReactiveController {
  private host: ReactiveControllerHost;
  private onLocaleChange = () => {
    this.host.requestUpdate();
  };

  constructor(host: ReactiveControllerHost) {
    this.host = host;
    host.addController(this);
  }

  hostConnected() {
    listeners.add(this.onLocaleChange);
  }

  hostDisconnected() {
    listeners.delete(this.onLocaleChange);
  }
}

const MESSAGES = {
  zh: {
    // Common
    'common.cancel': '取消',
    'common.save': '保存',
    'common.create': '创建',
    'common.restore': '还原',
    'common.clear': '清空',
    'common.rotate': '轮换',
    'common.revoke': '吊销',
    'common.archive': '归档',
    'common.delete': '永久删除',
    'common.unarchive': '取消归档',
    'common.rollback': '回滚',
    'common.discard': '放弃',
    'common.copy': '复制',
    'common.edit': '编辑',
    'common.show': '显示',
    'common.hide': '隐藏',
    'common.unsaved': '未保存',
    'common.custom': '自定义',
    'common.skipToMain': '跳至主内容',
    'common.home': 'RSS MCP 首页',

    // Theme & Locale controls
    'theme.palette': '主题取色',
    'theme.presetCobalt': '钴蓝',
    'theme.presetTeal': '青碧',
    'theme.presetForest': '森绿',
    'theme.presetAmber': '琥珀',
    'theme.presetCoral': '赤陶',
    'theme.presetSlate': '石板',
    'theme.paletteTitle': '动态取色',
    'theme.customColor': '自定义主题色',
    'theme.toLight': '切换到浅色主题',
    'theme.toDark': '切换到深色主题',
    'theme.logout': '退出登录',
    'theme.switchLang': 'Switch to English',
    'theme.appearance': '外观设置',

    // Navigation & Page titles
    'nav.channels': '频道',
    'nav.instructions': '指令',
    'nav.security': '安全',
    'nav.aria': '主导航',
    'title.login': '登录 — RSS MCP',
    'title.setup': '初始化 — RSS MCP',
    'title.oauthAuthorize': 'OAuth 授权 — RSS MCP',
    'title.channels': '频道列表 — RSS MCP',
    'title.channelDetail': '{title} — 频道详情 — RSS MCP',
    'title.global': '全局指令 — RSS MCP',
    'title.security': '安全与密钥 — RSS MCP',

    // Login / Setup
    'auth.login': '登录',
    'auth.setup': '初始化',
    'auth.username': '账号',
    'auth.password': '密码',
    'auth.confirmPassword': '确认密码',
    'auth.loggingIn': '登录中…',
    'auth.initializing': '初始化中…',
    'auth.createAndLogin': '创建并登录',
    'auth.errUsernameRequired': '请输入账号',
    'auth.errPasswordRequired': '请输入密码',
    'auth.errPasswordMin': '密码至少 8 位',
    'auth.errPasswordMismatch': '两次密码不一致',
    'auth.errInvalidCreds': '账号或密码无效',
    'auth.showPassword': '显示密码',
    'auth.hidePassword': '隐藏密码',

    // OAuth Authorize
    'oauthAuth.title': 'OAuth 授权',
    'oauthAuth.requestDesc': '{client} 请求访问权限',
    'oauthAuth.scopes': '请求权限',
    'oauthAuth.scopeChannels': '读取与管理订阅频道',
    'oauthAuth.scopeItems': '发布、更新与删除条目',
    'oauthAuth.scopeInstructions': '读取全局与频道指令',
    'oauthAuth.deny': '拒绝',
    'oauthAuth.approve': '授权',
    'oauthAuth.approving': '授权中…',
    'oauthAuth.continue': '继续',
    'oauthAuth.approvedTitle': '已授权',
    'oauthAuth.approvedDesc': '已向 {client} 授予访问权限',
    'oauthAuth.deniedTitle': '已拒绝',
    'oauthAuth.deniedDesc': '未向 {client} 授予访问权限',
    'oauthAuth.previewAgain': '重新预览',
    'oauthAuth.backConsole': '返回控制台',

    // Channels Overview
    'channels.title': '频道列表',
    'channels.searchPlaceholder': '搜索频道、slug 或标签',
    'channels.clearSearch': '清空搜索',
    'channels.suggestionsAria': '搜索候选项',
    'channels.noMatches': '无匹配结果',
    'channels.groupChannels': '频道',
    'channels.groupTags': '标签',
    'channels.tagChannelCount': '{count} 个频道',
    'channels.exportOpml': '导出 OPML',
    'channels.newChannel': '新建频道',
    'channels.filterAll': '全部',
    'channels.filterActive': '已发布',
    'channels.filterPaused': '未发布',
    'channels.filterArchived': '已归档',
    'channels.colChannel': '频道',
    'channels.colCapacity': '容量',
    'channels.colLastPublished': '最近发布',
    'channels.colStatus': '状态',
    'channels.colActions': '操作',
    'channels.empty': '暂无频道',
    'channels.emptyFiltered': '暂无匹配频道',
    'channels.hiddenArchivedHint': '另有 {count} 个已归档频道匹配当前搜索',
    'channels.switchActiveTitle': '已发布，点击转为未发布',
    'channels.switchPausedTitle': '未发布，点击发布',
    'channels.copyRss': '复制 RSS 链接',
    'channels.archiveChannel': '归档频道',
    'channels.unarchiveChannel': '取消归档',
    'channels.deleteChannel': '永久删除频道',

    // Channel Create Dialog
    'create.headline': '新建频道',
    'create.title': '频道标题',
    'create.titlePlaceholder': '例如 AI 每周精选',
    'create.slug': '频道标识',
    'create.slugPlaceholder': '例如 ai-weekly',
    'create.description': '频道描述',
    'create.maxItems': '最大条目数',
    'create.language': '语言',
    'create.tags': '标签',
    'create.moreOptions': '更多选项',
    'create.siteUrl': '站点 URL',
    'create.imageUrl': '封面 URL',
    'create.ttl': '缓存 TTL',
    'create.instructions': '频道指令',
    'create.errSlug': '2–64 位小写字母、数字或连字符，不能以连字符开头或结尾',
    'create.errSlugArchived': '该 slug 位于「已归档」中，可直接取消归档',
    'create.errSlugExists': '频道 "{slug}" 已存在',
    'create.errTitle': '标题必填，1–200 字',
    'create.errDesc': '描述必填，1–1000 字',
    'create.errMaxItems': '必须为 1–500 的整数',
    'create.errLang': '请填写 BCP-47 语言标签',
    'create.errUrl': '必须为合法的 http(s) URL',
    'create.errTtl': '必须为 1–10080 的整数',
    'create.errInstructions': '超出 {max} 字符上限',
    'create.errTags': '最多 {maxTags} 个标签，每个 1–{maxLen} 字符',

    // Channel Detail
    'detail.back': '返回频道列表',
    'detail.tabConfig': '基础配置',
    'detail.tabInstructions': '频道指令',
    'detail.tabRevisions': '版本 ({count})',
    'detail.tabItems': '条目 ({count})',
    'detail.archivedBanner': '已归档 · {remaining}，取消归档后恢复原状态。',
    'detail.pruneBanner': '保存后将裁剪最旧的 {count} 条内容（可回滚）。',
    'detail.sectionBasic': '基础信息',
    'detail.sectionRetention': '保留策略与站点元数据',
    'detail.noRevisions': '暂无版本',
    'detail.currentVersion': '当前版本',
    'rev.inserted': '+{n} 新增',
    'rev.updated': '~{n} 更新',
    'rev.deleted': '-{n} 删除',
    'rev.pruned': '-{n} 裁剪',
    'rev.created': '创建了频道',
    'rev.rolledBackTo': '回滚至 {version}',
    'rev.renamedTo': '{from} → {to}',
    'rev.moreItems': '等 {n} 篇',
    'rev.field.title': '标题',
    'rev.field.description': '描述',
    'rev.field.tags': '标签',
    'rev.field.site_url': '站点链接',
    'rev.field.image_url': '封面图标',
    'rev.field.ttl': '刷新间隔',
    'rev.field.instructions': '频道指令',
    'rev.field.language': '语言',
    'rev.field.max_items': '最大条目数',
    'rev.field.status': '状态',
    'detail.searchItems': '搜索条目',
    'detail.noItems': '暂无条目',
    'detail.noMatchedItems': '无匹配条目',
    'detail.copyGuid': '复制 GUID',
    'detail.openLink': '打开原文链接',
    'detail.media': '媒体 {duration}',
    'detail.archiveHeadline': '归档「{title}」？',
    'detail.archiveContent': '归档后订阅失效，7 天后自动删除。',
    'detail.deleteHeadline': '永久删除「{title}」？',
    'detail.deleteContent': '将立即彻底删除该频道及其全部条目、版本历史与租约，操作不可恢复。',
    'detail.renameHeadline': '重命名频道标识？',
    'detail.renameContent': '将从 {from} 改为 {to}。旧的订阅地址和标识会立即失效（无重定向、不保留旧频道）；条目、版本历史与活跃租约将完整迁移。',
    'detail.renameConfirm': '确认重命名',
    'detail.rollbackHeadline': '回滚至 {version}',
    'detail.rollbackTarget': '新版本',
    'detail.diffConfig': '配置变更 ({count})',
    'detail.diffRemoved': '移除条目 ({count})',
    'detail.diffRestored': '恢复条目 ({count})',
    'detail.diffEmpty': '无内容差异',
    'detail.diffReverted': '更新 {count} 条条目',
    'detail.rollbackPreviewError': '无法加载回滚预览',
    'detail.retryPreview': '重试',
    'detail.expandSummary': '展开摘要',
    'detail.collapseSummary': '收起摘要',
    'detail.instructionsHashTitle': '频道指令指纹',
    'detail.instructionsQuotaAria': '频道指令字符用量 {used} / {max}',
    'channels.capacityAria': '容量 {used} / {max}',
    'common.loading': '加载中',
    'oauthAuth.errFailed': '授权失败',
    'oauthAuth.errDeniedFailed': '拒绝授权失败',

    // Global Instructions
    'global.title': '全局指令',
    'global.unconfigured': '未配置',
    'global.label': '指令内容',
    'global.errEmpty': '内容不能为空',
    'global.errMax': '超出 {max} 字符上限',
    'global.clearHeadline': '清空全局指令？',
    'global.clearContent': '清空后全局指令置空，并生成新的日期版本。',

    // Security & Keys
    'security.title': '安全与密钥',
    'security.tabKeys': '密钥管理',
    'security.tabOAuth': 'OAuth 授权 ({count})',
    'security.tabAccount': '管理员账号',
    'security.feedToken': '访问令牌',
    'security.feedTokenSub': 'RSS · JSON · OPML',
    'security.mcpToken': 'MCP 令牌',
    'security.mcpTokenSub': 'Bearer Token',
    'security.revokeAll': '全部吊销',
    'security.colClient': '客户端',
    'security.colScopes': '权限',
    'security.colActive': '最近活跃',
    'security.colExpires': '有效期',
    'security.colActions': '操作',
    'security.noGrants': '暂无授权',
    'security.revokeAllHeadline': '吊销全部授权？',
    'security.revokeOneHeadline': '吊销授权？',
    'security.revokeAllContent': '将吊销全部 {count} 个 OAuth 授权。',
    'security.revokeOneContent': '将吊销「{name}」的 OAuth 授权。',
    'security.rotateFeedHeadline': '轮换访问令牌？',
    'security.rotateMcpHeadline': '轮换 MCP 令牌？',
    'security.rotateFeedContent': '轮换后原访问令牌立即失效。',
    'security.rotateMcpContent': '轮换后原 Bearer Token 立即失效。',
    'security.editFeedHeadline': '编辑访问令牌',
    'security.editFeedHint': '保存后原令牌立即失效',
    'security.errTokenRequired': '请输入访问令牌',
    'security.errTokenMin': '令牌长度至少 8 位',
    'security.errTokenSpace': '不能包含空格',
    'security.currentPassword': '当前密码',
    'security.newPassword': '新密码',
    'security.confirmNewPassword': '确认新密码',
    'security.errCurrentPwd': '请输入当前密码',
    'security.errNewPwdMin': '新密码至少 8 位',
    'security.errNewPwdMismatch': '两次新密码不一致',

    // Dirty Guard
    'dirty.headline': '放弃更改？',
    'dirty.content': '离开后未保存的修改将丢失。',

    // Snackbars
    'toast.setupDone': '已完成初始化',
    'toast.loggedIn': '已登录',
    'toast.copied': '已复制{label}',
    'toast.copyFailed': '复制失败',
    'toast.noExportChannels': '无可导出的频道',
    'toast.exportedOpml': '已导出 OPML（{count} 个频道）',
    'toast.createdChannel': '已创建「{title}」',
    'toast.savedVersion': '已保存（{version}）',
    'toast.savedPruned': '已保存（{version}，裁剪 {pruned} 条）',
    'toast.renamedChannel': '已重命名为 {slug}（{version}）',
    'toast.renameFailedAfterSave': '配置已保存，但重命名失败：{error}',
    'toast.statusActive': '已发布',
    'toast.statusPaused': '已转为未发布',
    'toast.statusArchived': '已归档',
    'toast.unarchived': '已取消归档，恢复为{status}',
    'toast.deletedChannel': '已永久删除「{title}」',
    'toast.rolledBack': '已回滚至 {target}（新版本 {next}）',
    'toast.clearedVersion': '已清空（{version}）',
    'toast.revokedOne': '已吊销「{name}」',
    'toast.revokedAll': '已吊销全部授权',
    'toast.rotatedFeed': '已轮换访问令牌',
    'toast.rotatedMcp': '已轮换 MCP 令牌',
    'toast.updatedFeed': '已更新访问令牌',
    'toast.mcpEnabled': '已启用 MCP 令牌',
    'toast.mcpDisabled': '已关闭 MCP 令牌',
    'toast.accountUpdated': '已更新账号',
    'toast.accountPwdUpdated': '已更新账号与密码',

    // Relative time & actions
    'time.never': '从未发布',
    'time.justNow': '刚刚',
    'time.minsAgo': '{n} 分钟前',
    'time.hoursAgo': '{n} 小时前',
    'time.daysAgo': '{n} 天前',
    'time.purgeSoon': '即将自动清理',
    'time.purgeInDays': '{n} 天后自动清理',
    'time.expired': '已到期',
    'time.expiresInDays': '{n} 天后到期',
    'rev.create_channel': '创建频道',
    'rev.update_channel': '更新配置',
    'rev.set_status': '变更状态',
    'rev.publish_items': '发布条目',
    'rev.delete_item': '删除条目',
    'rev.rollback': '版本回滚',
  },
  en: {
    // Common
    'common.cancel': 'Cancel',
    'common.save': 'Save',
    'common.create': 'Create',
    'common.restore': 'Reset',
    'common.clear': 'Clear',
    'common.rotate': 'Rotate',
    'common.revoke': 'Revoke',
    'common.archive': 'Archive',
    'common.delete': 'Delete',
    'common.unarchive': 'Unarchive',
    'common.rollback': 'Rollback',
    'common.discard': 'Discard',
    'common.copy': 'Copy',
    'common.edit': 'Edit',
    'common.show': 'Show',
    'common.hide': 'Hide',
    'common.unsaved': 'Unsaved',
    'common.custom': 'Custom',
    'common.skipToMain': 'Skip to content',
    'common.home': 'RSS MCP Home',

    // Theme & Locale controls
    'theme.palette': 'Theme Color',
    'theme.presetCobalt': 'Cobalt',
    'theme.presetTeal': 'Teal',
    'theme.presetForest': 'Forest',
    'theme.presetAmber': 'Amber',
    'theme.presetCoral': 'Coral',
    'theme.presetSlate': 'Slate',
    'theme.paletteTitle': 'Dynamic Color',
    'theme.customColor': 'Custom Color',
    'theme.toLight': 'Light Mode',
    'theme.toDark': 'Dark Mode',
    'theme.logout': 'Sign Out',
    'theme.switchLang': '切换到中文',
    'theme.appearance': 'Appearance',

    // Navigation & Page titles
    'nav.channels': 'Channels',
    'nav.instructions': 'Instructions',
    'nav.security': 'Security',
    'nav.aria': 'Primary Navigation',
    'title.login': 'Sign In — RSS MCP',
    'title.setup': 'Setup — RSS MCP',
    'title.oauthAuthorize': 'OAuth Authorize — RSS MCP',
    'title.channels': 'Channels — RSS MCP',
    'title.channelDetail': '{title} — Channel — RSS MCP',
    'title.global': 'Global Instructions — RSS MCP',
    'title.security': 'Security & Keys — RSS MCP',

    // Login / Setup
    'auth.login': 'Sign In',
    'auth.setup': 'Setup',
    'auth.username': 'Username',
    'auth.password': 'Password',
    'auth.confirmPassword': 'Confirm Password',
    'auth.loggingIn': 'Signing in…',
    'auth.initializing': 'Initializing…',
    'auth.createAndLogin': 'Create & Sign In',
    'auth.errUsernameRequired': 'Username is required',
    'auth.errPasswordRequired': 'Password is required',
    'auth.errPasswordMin': 'At least 8 characters',
    'auth.errPasswordMismatch': 'Passwords do not match',
    'auth.errInvalidCreds': 'Invalid username or password',
    'auth.showPassword': 'Show password',
    'auth.hidePassword': 'Hide password',

    // OAuth Authorize
    'oauthAuth.title': 'OAuth Authorize',
    'oauthAuth.requestDesc': '{client} is requesting access',
    'oauthAuth.scopes': 'Scopes',
    'oauthAuth.scopeChannels': 'Read & manage channels',
    'oauthAuth.scopeItems': 'Publish, update & delete items',
    'oauthAuth.scopeInstructions': 'Read global & channel instructions',
    'oauthAuth.deny': 'Deny',
    'oauthAuth.approve': 'Authorize',
    'oauthAuth.approving': 'Authorizing…',
    'oauthAuth.continue': 'Continue',
    'oauthAuth.approvedTitle': 'Authorized',
    'oauthAuth.approvedDesc': 'Access granted to {client}',
    'oauthAuth.deniedTitle': 'Denied',
    'oauthAuth.deniedDesc': 'Access denied for {client}',
    'oauthAuth.previewAgain': 'Reset Preview',
    'oauthAuth.backConsole': 'Back to Console',

    // Channels Overview
    'channels.title': 'Channels',
    'channels.searchPlaceholder': 'Search channels, slugs, or tags',
    'channels.clearSearch': 'Clear search',
    'channels.suggestionsAria': 'Search suggestions',
    'channels.noMatches': 'No matches',
    'channels.groupChannels': 'Channels',
    'channels.groupTags': 'Tags',
    'channels.tagChannelCount': '{count} channels',
    'channels.exportOpml': 'Export OPML',
    'channels.newChannel': 'New Channel',
    'channels.filterAll': 'All',
    'channels.filterActive': 'Published',
    'channels.filterPaused': 'Paused',
    'channels.filterArchived': 'Archived',
    'channels.colChannel': 'Channel',
    'channels.colCapacity': 'Capacity',
    'channels.colLastPublished': 'Published',
    'channels.colStatus': 'Status',
    'channels.colActions': 'Actions',
    'channels.empty': 'No channels',
    'channels.emptyFiltered': 'No matching channels',
    'channels.hiddenArchivedHint': '{count} archived channels match this search',
    'channels.switchActiveTitle': 'Published — click to pause',
    'channels.switchPausedTitle': 'Paused — click to publish',
    'channels.copyRss': 'Copy RSS URL',
    'channels.archiveChannel': 'Archive Channel',
    'channels.unarchiveChannel': 'Unarchive',
    'channels.deleteChannel': 'Delete permanently',

    // Channel Create Dialog
    'create.headline': 'New Channel',
    'create.title': 'Title',
    'create.titlePlaceholder': 'e.g. AI Weekly',
    'create.slug': 'Slug',
    'create.slugPlaceholder': 'e.g. ai-weekly',
    'create.description': 'Description',
    'create.maxItems': 'Max Items',
    'create.language': 'Language',
    'create.tags': 'Tags',
    'create.moreOptions': 'Advanced',
    'create.siteUrl': 'Site URL',
    'create.imageUrl': 'Cover URL',
    'create.ttl': 'Cache TTL',
    'create.instructions': 'Channel Instructions',
    'create.errSlug': '2–64 lowercase letters, digits, or hyphens',
    'create.errSlugArchived': 'Slug exists in Archived; unarchive it instead',
    'create.errSlugExists': 'Channel "{slug}" already exists',
    'create.errTitle': 'Required, 1–200 chars',
    'create.errDesc': 'Required, 1–1000 chars',
    'create.errMaxItems': 'Integer between 1 and 500',
    'create.errLang': 'Valid BCP-47 tag required',
    'create.errUrl': 'Valid http(s) URL required',
    'create.errTtl': 'Integer between 1 and 10080',
    'create.errInstructions': 'Exceeds {max} chars limit',
    'create.errTags': 'At most {maxTags} tags, 1–{maxLen} chars each',

    // Channel Detail
    'detail.back': 'Back to Channels',
    'detail.tabConfig': 'Config',
    'detail.tabInstructions': 'Instructions',
    'detail.tabRevisions': 'Revisions ({count})',
    'detail.tabItems': 'Items ({count})',
    'detail.archivedBanner': 'Archived · {remaining}. Unarchiving restores prior status.',
    'detail.pruneBanner': 'Saving will prune {count} oldest items (reversible).',
    'detail.sectionBasic': 'Metadata',
    'detail.sectionRetention': 'Retention & Site',
    'detail.noRevisions': 'No revisions',
    'detail.currentVersion': 'Current',
    'rev.inserted': '+{n} added',
    'rev.updated': '~{n} updated',
    'rev.deleted': '-{n} deleted',
    'rev.pruned': '-{n} pruned',
    'rev.created': 'Channel created',
    'rev.rolledBackTo': 'Rolled back to {version}',
    'rev.renamedTo': '{from} → {to}',
    'rev.moreItems': '+{n} more',
    'rev.field.title': 'Title',
    'rev.field.description': 'Description',
    'rev.field.tags': 'Tags',
    'rev.field.site_url': 'Site URL',
    'rev.field.image_url': 'Image URL',
    'rev.field.ttl': 'TTL',
    'rev.field.instructions': 'Instructions',
    'rev.field.language': 'Language',
    'rev.field.max_items': 'Max items',
    'rev.field.status': 'Status',
    'detail.searchItems': 'Search items',
    'detail.noItems': 'No items',
    'detail.noMatchedItems': 'No matching items',
    'detail.copyGuid': 'Copy GUID',
    'detail.openLink': 'Open Link',
    'detail.media': 'Media {duration}',
    'detail.archiveHeadline': 'Archive "{title}"?',
    'detail.archiveContent': 'Feeds become unavailable and purge after 7 days.',
    'detail.deleteHeadline': 'Permanently delete "{title}"?',
    'detail.deleteContent': 'This immediately removes the channel, all items, revision history, and any active lease. This action cannot be undone.',
    'detail.renameHeadline': 'Rename channel slug?',
    'detail.renameContent': 'Rename from {from} to {to}. The old slug and feed URL stop working immediately (no redirect or archived copy). All items, revision history, and any active lease move atomically.',
    'detail.renameConfirm': 'Rename',
    'detail.rollbackHeadline': 'Rollback to {version}',
    'detail.rollbackTarget': 'creates',
    'detail.diffConfig': 'Config Changes ({count})',
    'detail.diffRemoved': 'Removed Items ({count})',
    'detail.diffRestored': 'Restored Items ({count})',
    'detail.diffEmpty': 'No content diff',
    'detail.diffReverted': 'Reverted {count} item(s)',
    'detail.rollbackPreviewError': 'Failed to load rollback preview',
    'detail.retryPreview': 'Retry',
    'detail.expandSummary': 'Expand summary',
    'detail.collapseSummary': 'Collapse summary',
    'detail.instructionsHashTitle': 'Channel instructions hash',
    'detail.instructionsQuotaAria': 'Channel instructions usage {used} / {max}',
    'channels.capacityAria': 'Capacity {used} / {max}',
    'common.loading': 'Loading',
    'oauthAuth.errFailed': 'Authorization failed',
    'oauthAuth.errDeniedFailed': 'Failed to deny authorization',

    // Global Instructions
    'global.title': 'Global Instructions',
    'global.unconfigured': 'Not Set',
    'global.label': 'Instructions',
    'global.errEmpty': 'Content is required',
    'global.errMax': 'Exceeds {max} chars limit',
    'global.clearHeadline': 'Clear Global Instructions?',
    'global.clearContent': 'Global instructions will be cleared and assigned a new date version.',

    // Security & Keys
    'security.title': 'Security & Keys',
    'security.tabKeys': 'Tokens',
    'security.tabOAuth': 'OAuth Grants ({count})',
    'security.tabAccount': 'Account',
    'security.feedToken': 'Access Token',
    'security.feedTokenSub': 'RSS · JSON · OPML',
    'security.mcpToken': 'MCP Token',
    'security.mcpTokenSub': 'Bearer Token',
    'security.revokeAll': 'Revoke All',
    'security.colClient': 'Client',
    'security.colScopes': 'Scope',
    'security.colActive': 'Last Active',
    'security.colExpires': 'Expires',
    'security.colActions': 'Actions',
    'security.noGrants': 'No active grants',
    'security.revokeAllHeadline': 'Revoke All Grants?',
    'security.revokeOneHeadline': 'Revoke Grant?',
    'security.revokeAllContent': 'Revokes all {count} OAuth grants.',
    'security.revokeOneContent': 'Revokes OAuth grant for "{name}".',
    'security.rotateFeedHeadline': 'Rotate Access Token?',
    'security.rotateMcpHeadline': 'Rotate MCP Token?',
    'security.rotateFeedContent': 'The current access token will be invalidated immediately.',
    'security.rotateMcpContent': 'The current Bearer token will be invalidated immediately.',
    'security.editFeedHeadline': 'Edit Access Token',
    'security.editFeedHint': 'Previous token invalidates immediately',
    'security.errTokenRequired': 'Access token is required',
    'security.errTokenMin': 'At least 8 characters',
    'security.errTokenSpace': 'No whitespace allowed',
    'security.currentPassword': 'Current Password',
    'security.newPassword': 'New Password',
    'security.confirmNewPassword': 'Confirm New Password',
    'security.errCurrentPwd': 'Current password is required',
    'security.errNewPwdMin': 'At least 8 characters',
    'security.errNewPwdMismatch': 'Passwords do not match',

    // Dirty Guard
    'dirty.headline': 'Discard Changes?',
    'dirty.content': 'Unsaved edits will be lost.',

    // Snackbars
    'toast.setupDone': 'Setup complete',
    'toast.loggedIn': 'Signed in',
    'toast.copied': 'Copied {label}',
    'toast.copyFailed': 'Copy failed',
    'toast.noExportChannels': 'No channels to export',
    'toast.exportedOpml': 'Exported OPML ({count} channels)',
    'toast.createdChannel': 'Created "{title}"',
    'toast.savedVersion': 'Saved ({version})',
    'toast.savedPruned': 'Saved ({version}, pruned {pruned})',
    'toast.renamedChannel': 'Renamed to {slug} ({version})',
    'toast.renameFailedAfterSave': 'Config saved, but rename failed: {error}',
    'toast.statusActive': 'Published',
    'toast.statusPaused': 'Paused',
    'toast.statusArchived': 'Archived',
    'toast.unarchived': 'Unarchived ({status})',
    'toast.deletedChannel': 'Permanently deleted "{title}"',
    'toast.rolledBack': 'Rolled back to {target} (now {next})',
    'toast.clearedVersion': 'Cleared ({version})',
    'toast.revokedOne': 'Revoked "{name}"',
    'toast.revokedAll': 'Revoked all grants',
    'toast.rotatedFeed': 'Rotated access token',
    'toast.rotatedMcp': 'Rotated MCP token',
    'toast.updatedFeed': 'Updated access token',
    'toast.mcpEnabled': 'MCP token enabled',
    'toast.mcpDisabled': 'MCP token disabled',
    'toast.accountUpdated': 'Account updated',
    'toast.accountPwdUpdated': 'Account & password updated',

    // Relative time & actions
    'time.never': 'Never',
    'time.justNow': 'Just now',
    'time.minsAgo': '{n}m ago',
    'time.hoursAgo': '{n}h ago',
    'time.daysAgo': '{n}d ago',
    'time.purgeSoon': 'Purging soon',
    'time.purgeInDays': 'Purges in {n}d',
    'time.expired': 'Expired',
    'time.expiresInDays': 'Expires in {n}d',
    'rev.create_channel': 'Created',
    'rev.update_channel': 'Updated',
    'rev.set_status': 'Status',
    'rev.publish_items': 'Published',
    'rev.delete_item': 'Deleted',
    'rev.rollback': 'Rollback',
  },
} as const;

export type MessageKey = keyof typeof MESSAGES.zh;

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const dict = MESSAGES[currentLocale] ?? MESSAGES.en;
  let text: string = dict[key] ?? MESSAGES.en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return text;
}

export function formatRevisionActionLocalized(action: RevisionItem['action']): string {
  const key = `rev.${action}` as MessageKey;
  return t(key);
}
