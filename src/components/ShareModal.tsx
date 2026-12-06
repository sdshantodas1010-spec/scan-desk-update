import React, { useState } from 'react';
import { User } from 'firebase/auth';
import { Check, Copy, Link2, Loader2, LogIn, Share2, X } from 'lucide-react';
import { ScanDocument } from '../types/scanner';
import { createShareableLink } from '../utils/cloudVault';

interface ShareModalProps {
  document: ScanDocument;
  currentUser: User | null;
  onSignIn: () => Promise<User | null>;
  onClose: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  document: doc,
  currentUser,
  onSignIn,
  onClose,
}) => {
  const [daysValid, setDaysValid] = useState<1 | 7 | 30>(7);
  const [allowDownload, setAllowDownload] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleGenerate = async () => {
    setErrorMsg(null);
    let user = currentUser;
    if (!user) {
      setIsSigningIn(true);
      try {
        user = await onSignIn();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Sign-in cancelled.');
        setIsSigningIn(false);
        return;
      }
      setIsSigningIn(false);
    }
    if (!user) return;

    setIsCreating(true);
    try {
      const shareId = await createShareableLink(
        user.uid,
        doc,
        daysValid,
        allowDownload
      );
      const url = `${window.location.origin}/?share=${shareId}`;
      setShareUrl(url);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to publish share link. Check connection.'
      );
    } finally {
      setIsCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-teal-50 dark:bg-teal-950/70 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
              <Share2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                Share Document Snapshot
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {doc.title} · {doc.pages.length} page
                {doc.pages.length > 1 ? 's' : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {!currentUser && (
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0b1120] text-xs text-slate-600 dark:text-slate-300 space-y-2">
              <p>
                Sign in with your Google account to host secure read-only share
                links in your cloud vault.
              </p>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Link Expiration
            </label>
            <div className="grid grid-cols-3 gap-2">
              {([1, 7, 30] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  disabled={!!shareUrl}
                  onClick={() => setDaysValid(days)}
                  className={`py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                    daysValid === days
                      ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {days === 1 ? '24 Hours' : `${days} Days`}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                Allow PDF Download
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Recipients can export a PDF copy
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!!shareUrl}
              checked={allowDownload}
              onChange={(e) => setAllowDownload(e.target.checked)}
              className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
            />
          </label>

          {errorMsg && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {shareUrl ? (
            <div className="space-y-2.5 pt-1">
              <div className="text-xs font-semibold text-teal-700 dark:text-teal-400 flex items-center gap-1.5">
                <Check className="w-4 h-4" />
                <span>Shareable Link Ready</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  className="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 font-mono focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  className="px-3.5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={isCreating || isSigningIn}
              onClick={handleGenerate}
              className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              {isCreating || isSigningIn ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {isSigningIn
                      ? 'Connecting Google Account...'
                      : 'Publishing Snapshot...'}
                  </span>
                </>
              ) : currentUser ? (
                <>
                  <Link2 className="w-4 h-4" />
                  <span>Create Share Link</span>
                </>
              ) : (
                <>
                  <LogIn className="w-4 h-4" />
                  <span>Sign in with Google &amp; Share</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
