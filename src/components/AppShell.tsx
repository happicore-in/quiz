import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Bell,
  BookOpenCheck,
  ClipboardList,
  CloudDownload,
  Database,
  FileSpreadsheet,
  FileUp,
  History,
  LayoutDashboard,
  ListChecks,
  Lock,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sun,
  User,
  X,
} from 'lucide-react';
import type { ProcessingNotification, WorkspaceId } from '../types.ts';
import { cn, formatDateTime } from '../lib/utils.ts';

export type NavRoute =
  | 'quiz-dashboard'
  | 'available-quizzes'
  | 'quiz-history'
  | 'admin-overview'
  | 'upload-paper'
  | 'question-bank'
  | 'quiz-manager'
  | 'google-docs-sync'
  | 'import-history'
  | 'settings';

interface NavItem {
  id: NavRoute;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const QUESTION_ZONE_ITEMS: NavItem[] = [
  { id: 'quiz-dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'available-quizzes', label: 'Available Papers', icon: ClipboardList },
  { id: 'quiz-history', label: 'Paper History', icon: History },
];

const ADMIN_ZONE_ITEMS: NavItem[] = [
  { id: 'admin-overview', label: 'Admin Overview', icon: ShieldAlert },
  { id: 'upload-paper', label: 'Upload Question Paper', icon: FileUp },
  { id: 'question-bank', label: 'Question Bank', icon: Database },
  { id: 'quiz-manager', label: 'Quiz Manager', icon: ListChecks },
  { id: 'google-docs-sync', label: 'Google Docs Sync', icon: CloudDownload },
  { id: 'import-history', label: 'Import History', icon: FileSpreadsheet },
];

export function AppShell({
  workspace,
  onSwitchWorkspace,
  onOpenWorkspaceSelector,
  activeRoute,
  onNavigate,
  globalSearch,
  onGlobalSearchChange,
  onSubmitSearch,
  notifications,
  onMarkNotificationsRead,
  theme,
  onToggleTheme,
  onLockWorkspace,
  children,
}: {
  workspace: WorkspaceId;
  onSwitchWorkspace: (next: WorkspaceId) => void;
  onOpenWorkspaceSelector: () => void;
  activeRoute: NavRoute;
  onNavigate: (route: NavRoute) => void;
  globalSearch: string;
  onGlobalSearchChange: (val: string) => void;
  onSubmitSearch: () => void;
  notifications: ProcessingNotification[];
  onMarkNotificationsRead: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLockWorkspace: () => void;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const unreadCount = notifications.filter((n) => !n.read).length;
  const sidebarItems = workspace === 'question' ? QUESTION_ZONE_ITEMS : ADMIN_ZONE_ITEMS;
  const workspaceLabel = workspace === 'question' ? 'Question Zone' : 'Admin Zone';

  const activeItemLabel =
    activeRoute === 'settings'
      ? 'Settings'
      : sidebarItems.find((item) => item.id === activeRoute)?.label ??
        (workspace === 'question' ? 'Dashboard' : 'Admin Overview');

  const handleNavClick = (id: NavRoute) => {
    onNavigate(id);
    setMobileOpen(false);
  };

  const handleWorkspaceSwitch = (next: WorkspaceId) => {
    if (next !== workspace) {
      onSwitchWorkspace(next);
    }
    setMobileOpen(false);
  };

  const renderSidebarContent = (isMobile = false) => (
    <div className="flex flex-col h-full">
      <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 shrink-0">
        {(!collapsed || isMobile) && (
          <button
            type="button"
            onClick={() => handleNavClick(workspace === 'question' ? 'quiz-dashboard' : 'admin-overview')}
            className="flex items-center gap-2.5 text-left cursor-pointer"
          >
            <div className="w-8 h-8 rounded-lg bg-[#2563EB] text-white flex items-center justify-center font-bold text-sm shrink-0">
              MQ
            </div>
            <span className="font-display font-bold text-base tracking-tight text-[#0F172A] dark:text-white whitespace-nowrap">
              MyQuiz AI
            </span>
          </button>
        )}
        {!isMobile ? (
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer mx-auto"
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Mobile workspace switcher inside drawer */}
      {isMobile && (
        <div className="px-3 pt-3 pb-1 border-b border-slate-100 dark:border-slate-800">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
            <button
              type="button"
              onClick={() => handleWorkspaceSwitch('question')}
              className={cn(
                'px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                workspace === 'question'
                  ? 'bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              Question Zone
            </button>
            <button
              type="button"
              onClick={() => handleWorkspaceSwitch('admin')}
              className={cn(
                'px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                workspace === 'admin'
                  ? 'bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              Admin Zone
            </button>
          </div>
        </div>
      )}

      <nav className="flex-1 overflow-y-auto px-3 py-5" aria-label={`${workspaceLabel} navigation`}>
        {(!collapsed || isMobile) && (
          <div className="px-2.5 mb-2 text-[11px] font-semibold tracking-wide text-[#64748B] dark:text-slate-400">
            {workspaceLabel}
          </div>
        )}
        <div className="space-y-1">
          {sidebarItems.map((item) => {
            const Icon = item.icon;
            const active = activeRoute === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                title={collapsed && !isMobile ? item.label : undefined}
                onClick={() => handleNavClick(item.id)}
                className={cn(
                  'w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 hover:text-[#0F172A] dark:hover:text-white',
                  collapsed && !isMobile && 'justify-center px-2'
                )}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Bottom workspace shortcut */}
      <div className="p-3 border-t border-slate-200/80 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => handleWorkspaceSwitch(workspace === 'question' ? 'admin' : 'question')}
          title={collapsed && !isMobile ? `Switch to ${workspace === 'question' ? 'Admin Zone' : 'Question Zone'}` : undefined}
          className={cn(
            'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#2563EB] transition-colors cursor-pointer',
            collapsed && !isMobile && 'justify-center px-2'
          )}
        >
          <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
          {(!collapsed || isMobile) && (
            <span className="truncate">
              Switch to {workspace === 'question' ? 'Admin Zone' : 'Question Zone'}
            </span>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-950 text-[#0F172A] dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside
        data-testid={`sidebar-${workspace}`}
        className={cn(
          'hidden lg:flex flex-col bg-white dark:bg-slate-900 border-r border-slate-200/90 dark:border-slate-800 shrink-0 transition-[width] duration-200 sticky top-0 h-screen',
          collapsed ? 'w-[72px]' : 'w-[252px]'
        )}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/40" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full border-r border-slate-200 dark:border-slate-800 z-10">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden">
        {/* Top Navigation Bar */}
        <header className="min-h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200/90 dark:border-slate-800 px-3 sm:px-4 lg:px-6 sticky top-0 z-30">
          <div className="h-16 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation menu"
                className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <Menu className="w-5 h-5" />
              </button>
              <h2 className="text-sm sm:text-base font-semibold text-[#0F172A] dark:text-white truncate">
                {activeItemLabel}
              </h2>
            </div>

            {/* Clear Workspace Switcher in Application Header */}
            <div
              data-testid="header-workspace-switcher"
              className="hidden sm:inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200/70 dark:border-slate-700/70 shrink-0"
              role="group"
              aria-label="Workspace switcher"
            >
              <button
                type="button"
                data-testid="switch-workspace-question"
                onClick={() => handleWorkspaceSwitch('question')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all cursor-pointer whitespace-nowrap',
                  workspace === 'question'
                    ? 'bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white'
                )}
              >
                <BookOpenCheck className="w-3.5 h-3.5" />
                Question Zone
              </button>
              <button
                type="button"
                data-testid="switch-workspace-admin"
                onClick={() => handleWorkspaceSwitch('admin')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-all cursor-pointer whitespace-nowrap',
                  workspace === 'admin'
                    ? 'bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white'
                )}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Admin Zone
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSubmitSearch();
              }}
              className="hidden xl:flex items-center flex-1 max-w-xs relative"
            >
              <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="search"
                value={globalSearch}
                onChange={(e) => onGlobalSearchChange(e.target.value)}
                placeholder={workspace === 'question' ? 'Search papers...' : 'Search questions or papers...'}
                className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#F8FAFC] dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-[#0F172A] dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30"
              />
            </form>

            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 relative">
              <button
                type="button"
                onClick={() => setMobileSearchOpen((s) => !s)}
                aria-label="Toggle search"
                className="xl:hidden p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#0F172A] dark:hover:text-white transition-colors cursor-pointer"
              >
                <Search className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label="Toggle color theme"
                className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#0F172A] dark:hover:text-white transition-colors cursor-pointer"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              {/* Notifications Area */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen((o) => !o);
                    setProfileOpen(false);
                    if (!notifOpen) onMarkNotificationsRead();
                  }}
                  aria-label="Processing notifications"
                  className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#0F172A] dark:hover:text-white transition-colors relative cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#2563EB]" />
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-[min(20rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg p-3 z-40">
                    <div className="flex items-center justify-between px-1 pb-2 border-b border-slate-100 dark:border-slate-800">
                      <span className="text-xs font-semibold text-[#0F172A] dark:text-white">
                        Processing & Import Status
                      </span>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 mt-1">
                      {notifications.length === 0 ? (
                        <p className="text-xs text-[#64748B] dark:text-slate-400 py-6 text-center">
                          No recent document imports or OCR tasks.
                        </p>
                      ) : (
                        notifications.map((n) => (
                          <div key={n.id} className="py-2.5 px-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-[#0F172A] dark:text-white truncate">
                                {n.title}
                              </span>
                              <span
                                className={cn(
                                  'text-[11px] font-medium shrink-0',
                                  n.status === 'completed'
                                    ? 'text-[#16A34A]'
                                    : n.status === 'error'
                                      ? 'text-[#DC2626]'
                                      : n.status === 'warning'
                                        ? 'text-amber-600'
                                        : 'text-[#2563EB]'
                                )}
                              >
                                {n.status}
                              </span>
                            </div>
                            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">{n.detail}</p>
                            <p className="text-[11px] text-slate-400 mt-1 tabular-nums">{formatDateTime(n.createdAt)}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Profile & Settings Menu */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen((o) => !o);
                    setNotifOpen(false);
                  }}
                  aria-label="Account menu"
                  className="flex items-center gap-2 p-1 pr-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <div className="w-7 h-7 rounded-full overflow-hidden bg-slate-200 dark:bg-slate-700 shrink-0 flex items-center justify-center">
                    <User className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
                  </div>
                  <span className="hidden md:inline text-xs font-medium text-[#0F172A] dark:text-slate-200 whitespace-nowrap">
                    Account
                  </span>
                </button>

                {profileOpen && (
                  <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg py-1.5 z-40">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onOpenWorkspaceSelector();
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                      Workspace Selection Screen
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        handleNavClick('settings');
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      Settings & Backups
                    </button>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        onLockWorkspace();
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-medium text-[#DC2626] hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-2 cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      Lock Workspace
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {mobileSearchOpen && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setMobileSearchOpen(false);
                onSubmitSearch();
              }}
              className="xl:hidden pb-3 flex items-center gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  type="search"
                  value={globalSearch}
                  onChange={(e) => onGlobalSearchChange(e.target.value)}
                  placeholder="Search questions, papers, or quizzes..."
                  className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#F8FAFC] dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-[#0F172A] dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30"
                />
              </div>
              <button
                type="submit"
                className="px-3 h-9 rounded-lg bg-[#2563EB] text-white text-xs font-medium shrink-0 cursor-pointer"
              >
                Go
              </button>
            </form>
          )}
        </header>

        {/* Main Scrollable Viewport */}
        <main className="flex-1 p-4 lg:p-8 max-w-[1360px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
