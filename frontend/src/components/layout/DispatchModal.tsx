import { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'motion/react';
import { X, Send, StickyNote, AlertTriangle, User, Users, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { endpoints } from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import { ApiError } from '@/api/client';

interface DispatchModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DispatchModal({ open, onOpenChange }: DispatchModalProps) {
  const [tab, setTab] = useState<'note' | 'issue'>('note');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [selectedUser, setSelectedUser] = useState<string>('');
  const [severity, setSeverity] = useState<'critical' | 'warning' | 'info'>('warning');
  const [statusMessage, setStatusMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const authUser = useAuthStore((s) => s.user);
  // Writing to everybody, or as critical, is for people who respond to alerts
  const mayAlarm = useAuthStore((s) => s.has('alerts.respond'));
  const queryClient = useQueryClient();

  // Close modal when Escape key is pressed
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onOpenChange(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  // Fetch all recipients securely via API client with CSRF token
  const { data: recipientData } = useQuery({
    queryKey: ['users-recipients'],
    queryFn: endpoints.users.recipients,
    enabled: open,
    staleTime: 60_000,
  });

  // Filter out the current user so they don't see themselves in the recipient list
  const availableUsers = useMemo(() => {
    const raw = recipientData?.users ?? [];
    if (!authUser) return raw;
    return raw.filter((u) => u.username !== authUser.username && u.id !== authUser.id);
  }, [recipientData, authUser]);

  const recipient = selectedUser || (mayAlarm ? 'All' : availableUsers[0]?.username ?? '');
  const authorName = authUser ? (authUser.name || authUser.username) : 'Guest';

  const mutation = useMutation({
    mutationFn: async () => {
      const isIssue = tab === 'issue';
      return endpoints.notifications.dispatchNote({
        type: tab,
        title: isIssue ? title.trim() : undefined,
        content: content.trim(),
        to: recipient ? [recipient] : [],
        severity,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
      setStatusMessage({ text: `${tab === 'note' ? 'Note' : 'Issue'} sent.` });
      setTimeout(() => {
        onOpenChange(false);
        setTitle('');
        setContent('');
        setSelectedUser('');
        setTab('note');
        setStatusMessage(null);
      }, 900);
    },
    onError: (err: Error) => {
      setStatusMessage({ text: (err instanceof ApiError && err.detail) || 'That was not sent. Try again.', error: true });
    },
  });

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[999] bg-black/75 backdrop-blur-md"
            onClick={() => onOpenChange(false)}
          />

          {/* Centered Modal Container */}
          <div className="fixed inset-0 z-[1000] flex items-center justify-center p-3 sm:p-6 pointer-events-none">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-xl rounded-2xl border border-surface-border bg-surface-elevated shadow-2xl pointer-events-auto flex flex-col max-h-[92vh] overflow-hidden"
            >
              {/* Header with NOTE | ISSUE Tab Selector */}
              <div className="flex items-center justify-between border-b border-surface-border bg-surface px-4 py-3.5 sm:px-5 shrink-0">
                <div className="flex items-center gap-1 rounded-xl border border-surface-border bg-surface-input p-1">
                  <button
                    type="button"
                    onClick={() => { setTab('note'); setStatusMessage(null); }}
                    className={cn(
                      'flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer',
                      tab === 'note'
                        ? 'bg-accent text-on-accent shadow-xs'
                        : 'text-text-muted hover:text-text-primary hover:bg-surface-elevated',
                    )}
                  >
                    <StickyNote className="h-3.5 w-3.5" /> NOTE
                  </button>
                  <button
                    type="button"
                    onClick={() => { setTab('issue'); setStatusMessage(null); }}
                    className={cn(
                      'flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer',
                      tab === 'issue'
                        ? 'bg-warn text-black/85 shadow-xs'
                        : 'text-text-muted hover:text-text-primary hover:bg-surface-elevated',
                    )}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" /> ISSUE
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="rounded-xl border border-surface-border/60 p-1.5 text-text-muted transition-colors hover:bg-surface hover:text-text-primary cursor-pointer"
                  aria-label="Close"
                  title="Close (Esc)"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Form Body */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                {/* Status alert banner */}
                {statusMessage && (
                  <div
                    className={cn(
                      'rounded-xl border px-3.5 py-2 text-xs font-semibold',
                      statusMessage.error
                        ? 'border-crit/40 bg-crit/15 text-crit'
                        : 'border-success/40 bg-success/15 text-success',
                    )}
                  >
                    {statusMessage.text}
                  </div>
                )}

                {/* Top Row: TO + FROM */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {/* TO: Selector */}
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                      <Users className="h-3.5 w-3.5 text-accent" /> TO:
                    </label>
                    <select
                      value={recipient}
                      onChange={(e) => setSelectedUser(e.target.value)}
                      className="w-full rounded-xl border border-surface-border bg-surface-input px-3 py-2 text-xs font-semibold text-text-primary outline-hidden focus:border-accent focus:ring-1 focus:ring-accent/40 cursor-pointer"
                    >
                      {mayAlarm && <option value="All" className="bg-surface-elevated text-text-primary">All Users</option>}
                      {!mayAlarm && availableUsers.length === 0 && <option value="">Nobody else here</option>}
                      {availableUsers.map((u) => (
                        <option key={u.id} value={u.username} className="bg-surface-elevated text-text-primary">
                          {u.name || u.username} ({u.username})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* FROM: Display */}
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                      <User className="h-3.5 w-3.5 text-info" /> FROM:
                    </label>
                    <div className="w-full rounded-xl border border-surface-border bg-surface-input px-3 py-2 text-xs font-semibold text-text-secondary select-none">
                      {authorName}
                    </div>
                  </div>
                </div>

                {/* If ISSUE tab: Title & Priority */}
                {tab === 'issue' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-1">
                    {/* TITLE */}
                    <div className="sm:col-span-2 space-y-1.5">
                      <label className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                        ISSUE TITLE:
                      </label>
                      <input
                        type="text"
                        placeholder="Brief title of the issue..."
                        maxLength={120}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full rounded-xl border border-surface-border bg-surface-input px-3 py-2 text-xs text-text-primary placeholder:text-text-muted outline-hidden focus:border-warn focus:ring-1 focus:ring-warn/40"
                      />
                    </div>

                    {/* ACTION / SEVERITY */}
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                        PRIORITY:
                      </label>
                      <select
                        value={severity}
                        onChange={(e) => setSeverity(e.target.value as any)}
                        className={cn(
                          'w-full rounded-xl border px-3 py-2 text-xs font-bold uppercase tracking-wider outline-hidden cursor-pointer',
                          severity === 'critical'
                            ? 'border-crit/50 bg-crit/15 text-crit focus:border-crit'
                            : severity === 'warning'
                            ? 'border-warn/50 bg-warn/15 text-warn focus:border-warn'
                            : 'border-info/50 bg-info/15 text-info focus:border-info',
                        )}
                      >
                        {mayAlarm && <option value="critical" className="bg-surface-elevated text-crit">Critical / Urgent</option>}
                        <option value="warning" className="bg-surface-elevated text-warn">Major / High</option>
                        <option value="info" className="bg-surface-elevated text-info">Minor / Low</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Main Textarea Content Form */}
                <div className="space-y-1.5 pt-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    {tab === 'note' ? 'NOTE CONTENT:' : 'ISSUE DETAILS:'}
                  </label>
                  <textarea
                    rows={6}
                    maxLength={4000}
                    placeholder={
                      tab === 'note'
                        ? 'Write task or note description here...'
                        : 'Describe the issue, symptoms, affected servers, and action needed...'
                    }
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    className="w-full resize-none rounded-xl border border-surface-border bg-surface-input p-3.5 text-xs sm:text-sm text-text-primary placeholder:text-text-muted outline-hidden focus:border-accent focus:ring-1 focus:ring-accent/40"
                  />
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between border-t border-surface-border bg-surface px-4 py-3 sm:px-5 shrink-0">
                <span className="text-[11px] text-text-muted">
                  Shows on the dashboard, and by email where that is set up
                </span>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onOpenChange(false)}
                    className="rounded-xl border border-surface-border px-3.5 py-1.5 text-xs font-semibold text-text-secondary transition-colors hover:bg-surface-input hover:text-text-primary cursor-pointer"
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    disabled={!content.trim() || mutation.isPending}
                    onClick={() => mutation.mutate()}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                      tab === 'note'
                        ? 'bg-accent text-on-accent hover:bg-accent-hover'
                        : 'bg-warn text-black/85 hover:bg-warn/90',
                    )}
                  >
                    {mutation.isPending ? 'Sending…' : tab === 'note' ? 'Send Note' : 'Send Issue'}
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}
