import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  SHORTCUT_HELP_ENTRIES,
  filterPaletteCommands,
  type PaletteCommand,
} from '../lib/commandPalette';
import { getReaderCommandHandlers } from '../lib/readerCommands';
import { askNavigationVisible } from '../lib/rag/citations';
import { downloadTextFile } from '../lib/annotations';
import { isTauriRuntime, quickCaptureShowNative } from '../lib/platform';
import { LIBRARY_FILTER_LABELS, LIBRARY_SORT_LABELS } from '../lib/library';
import { READER_THEMES } from '../lib/theme';
import type { LibraryFilterKey, LibrarySortKey, ReaderLayout } from '../types';
import { Icon } from './Icons';
import { Modal } from './ui';
import { AnnotationExportDialog } from './AnnotationExportDialog';

export function ShortcutsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const groups = ['Global', 'Reader', 'General'] as const;
  return (
    <Modal open={open} onClose={onClose} title="Keyboard shortcuts">
      <div className="modal-form shortcuts-dialog" key="shortcuts-dialog">
        <p className="muted small">
          These shortcuts are active when focus is not inside a text field.
          Touch users can open the command palette and the same actions from
          buttons and menus.
        </p>
        {groups.map((group) => (
          <section key={group} className="shortcut-group">
            <h3>{group}</h3>
            {SHORTCUT_HELP_ENTRIES.filter((entry) => entry.group === group).map(
              (entry) => (
                <div className="shortcut-row" key={`${group}-${entry.description}`}>
                  <span>{entry.description}</span>
                  <span className="keycap-group">
                    {entry.keys.map((key) => (
                      <kbd key={key} className="keycap">
                        {key}
                      </kbd>
                    ))}
                  </span>
                </div>
              ),
            )}
          </section>
        ))}
        <p className="muted small">
          Keyboard shortcuts use Ctrl on Windows/Linux and Cmd on macOS.
        </p>
        <div className="modal-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function CommandPalette({
  open,
  onClose,
  onOpenShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  onOpenShortcuts: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const documents = useAppStore((s) => s.documents);
  const createNote = useAppStore((s) => s.createNote);
  const settings = useAppStore((s) => s.settings);
  const zenMode = useAppStore((s) => s.zenMode);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const updateReaderSettings = useAppStore((s) => s.updateReaderSettings);
  const setLibraryPrefs = useAppStore((s) => s.setLibraryPrefs);
  const exportBackup = useAppStore((s) => s.exportBackup);
  const toast = useAppStore((s) => s.toast);
  const syncUi = useAppStore((s) => s.syncUi);

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const commands = useMemo<PaletteCommand[]>(() => {
    const items: PaletteCommand[] = [];
    items.push(
      {
        id: 'go-home',
        group: 'Go to',
        label: 'Go to Home',
        keywords: ['navigate', 'start'],
        icon: 'home',
        onRun: () => navigate('/'),
      },
      {
        id: 'go-library',
        group: 'Go to',
        label: 'Go to Library',
        keywords: ['documents', 'shelf'],
        icon: 'library',
        onRun: () => navigate('/library'),
      },
      {
        id: 'go-workspaces',
        group: 'Go to',
        label: 'Shared workspaces',
        keywords: ['workspaces', 'collaborate', 'share', 'invite', 'members', 'roles'],
        icon: 'user',
        onRun: () => navigate('/workspaces'),
      },
      {
        id: 'go-rooms',
        group: 'Go to',
        label: 'Live rooms',
        keywords: ['rooms', 'read together', 'co-reading', 'live', 'guest', 'host'],
        icon: 'book-open',
        onRun: () => navigate('/rooms'),
      },
      {
        id: 'go-review',
        group: 'Go to',
        label: 'Review due questions',
        keywords: ['spaced repetition', 'srs', 'review', 'study', 'flashcards'],
        icon: 'repeat',
        onRun: () => navigate('/review'),
      },
      {
        id: 'go-progress',
        group: 'Go to',
        label: 'Study progress',
        keywords: [
          'progress',
          'streak',
          'heatmap',
          'skills',
          'milestones',
          'xp',
          'profile',
        ],
        icon: 'grid',
        onRun: () => navigate('/progress'),
      },
      {
        id: 'go-settings',
        group: 'Go to',
        label: 'Go to Settings',
        keywords: ['preferences', 'account'],
        icon: 'settings',
        onRun: () => navigate('/settings'),
      },
      ...(askNavigationVisible({
        configured: syncUi.configured,
        hostedCloud: syncUi.hostedCloud,
        askSelfHosted: syncUi.askSelfHosted,
      })
        ? [
            {
              id: 'go-ask',
              group: 'Go to',
              label: 'Ask your library',
              keywords: ['ask', 'rag', 'search library', 'citations', 'index'],
              icon: 'search',
              onRun: () => navigate('/ask'),
            },
          ]
        : []),
      {
        id: 'go-reading-settings',
        group: 'Go to',
        label: 'Reading appearance defaults',
        keywords: ['font', 'theme', 'appearance', 'text size', 'spacing'],
        onRun: () => navigate('/settings?section=appearance'),
      },
      {
        id: 'go-speech',
        group: 'Go to',
        label: 'Speech settings',
        keywords: ['voice', 'tts', 'narration', 'device speech', 'api key'],
        onRun: () => navigate('/settings?section=narration'),
      },
      {
        id: 'go-sync',
        group: 'Go to',
        label: 'Sync & Account',
        keywords: ['sign in', 'cloud', 'account', 'supabase'],
        onRun: () => navigate('/settings?section=sync'),
      },
      {
        id: 'go-storage',
        group: 'Go to',
        label: 'Storage & data',
        keywords: ['backup', 'restore', 'clear cache', 'remove all', 'delete'],
        onRun: () => navigate('/settings?section=data'),
      },
      {
        id: 'toggle-sidebar',
        group: 'Go to',
        label: settings.sidebarCollapsed
          ? 'Expand sidebar'
          : 'Collapse sidebar',
        keywords: ['panel', 'rail', 'layout'],
        onRun: () => {
          void toggleSidebar();
        },
      },
    );

    const reader = location.pathname.startsWith('/reader/');
    const handlers = reader ? getReaderCommandHandlers() : null;
    if (handlers) {
      items.push(
        {
          id: 'reader-contents',
          group: 'Reader',
          label: 'Open Contents',
          subtitle: 'Table of contents, highlights, bookmarks, notes',
          keywords: ['toc', 'chapters'],
          shortcut: 'T',
          onRun: handlers.openContents,
        },
        {
          id: 'reader-search',
          group: 'Reader',
          label: 'Search in this book',
          keywords: ['find text'],
          shortcut: '/',
          onRun: handlers.openSearch,
        },
        {
          id: 'reader-appearance',
          group: 'Reader',
          label: 'Open Appearance',
          subtitle: 'Typeface, text size, theme, spacing, layout',
          keywords: ['font', 'theme', 'size', 'layout'],
          shortcut: 'A',
          onRun: handlers.openAppearance,
        },
        {
          id: 'reader-text-filter',
          group: 'Reader',
          label: 'Open Text Filter',
          subtitle: 'Filter words for display and narration',
          keywords: ['filter', 'skip words', 'clean text'],
          onRun: handlers.openTextFilter,
        },
        {
          id: 'reader-play-pause',
          group: 'Reader',
          label: 'Play or pause narration',
          subtitle: 'Use device speech or your chosen provider',
          keywords: ['listen', 'speak', 'tts', 'audio'],
          shortcut: 'Space',
          onRun: handlers.togglePlay,
        },
        {
          id: 'reader-zen-mode',
          group: 'Reader',
          label: zenMode ? 'Exit Zen mode' : 'Enter Zen mode',
          subtitle: 'Full-screen reading without app chrome',
          keywords: ['focus', 'clear desk', 'distraction', 'fullscreen'],
          shortcut: 'F',
          onRun: handlers.toggleZenMode,
        },
        {
          id: 'reader-bookmarks',
          group: 'Reader',
          label: 'Open Bookmarks',
          subtitle: 'Jump to saved reading positions',
          keywords: ['bookmark', 'saved place'],
          onRun: handlers.openBookmarks,
        },
        {
          id: 'reader-notes',
          group: 'Reader',
          label: 'Open Notes',
          subtitle: 'See notes attached to this book',
          keywords: ['annotations', 'memo'],
          onRun: handlers.openNotes,
        },
        {
          id: 'reader-export',
          group: 'Reader',
          label: 'Export annotations',
          subtitle: 'Markdown, text, HTML, or JSON on this device',
          keywords: ['download', 'highlights', 'share'],
          onRun: handlers.openExport,
        },
        {
          id: 'reader-next-page',
          group: 'Reader',
          label: 'Next page',
          keywords: ['forward', 'turn', 'page down'],
          shortcut: '→',
          onRun: handlers.nextPage,
        },
        {
          id: 'reader-previous-page',
          group: 'Reader',
          label: 'Previous page',
          keywords: ['back', 'turn', 'page up'],
          shortcut: '←',
          onRun: handlers.previousPage,
        },
        {
          id: 'reader-original-page',
          group: 'Reader',
          label: 'Toggle original page',
          subtitle: 'Show the PDF page beside or instead of reflowed text',
          keywords: ['pdf', 'scan', 'facsimile', 'thumbnail'],
          onRun: handlers.toggleOriginalPage,
        },
        {
          id: 'reader-add-bookmark',
          group: 'Reader',
          label: 'Add bookmark at current position',
          keywords: ['save', 'mark place'],
          onRun: handlers.addBookmark,
        },
      );
    }
    for (const theme of READER_THEMES) {
      items.push({
        id: `theme-${theme.key}`,
        group: 'Reader',
        label: `Theme: ${theme.label}`,
        subtitle: theme.description,
        keywords: [
          'appearance',
          'theme',
          'palette',
          theme.key,
          theme.chrome === 'dark' ? 'dark' : 'light',
        ],
        onRun: () => void updateReaderSettings({ theme: theme.key }),
      });
    }
    items.push(
      {
        id: 'reader-layout-single',
        group: 'Reader',
        label: 'Reader layout: Single page',
        keywords: ['appearance', 'paged', 'spread'],
        onRun: () => void updateReaderSettings({ layout: 'single' as ReaderLayout }),
      },
      {
        id: 'reader-layout-continuous',
        group: 'Reader',
        label: 'Reader layout: Continuous',
        keywords: ['appearance', 'scroll', 'long'],
        onRun: () => void updateReaderSettings({ layout: 'continuous' as ReaderLayout }),
      },
      {
        id: 'reader-layout-two-page',
        group: 'Reader',
        label: 'Reader layout: Two-page spread',
        keywords: ['appearance', 'spread', 'wide'],
        onRun: () => void updateReaderSettings({ layout: 'two-page' as ReaderLayout }),
      },
    );

    [...documents]
      .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()))
      .forEach((book) => {
        const isNote = book.format === 'markdown';
        items.push({
          id: `book-${book.id}`,
          group: 'Documents',
          label: isNote ? `Open note: ${book.title}` : `Open ${book.title}`,
          subtitle: isNote
            ? `Markdown note · ${book.wordCount ?? 0} words`
            : book.pageCount > 0
              ? book.author?.trim() || 'Unknown author'
              : `${book.format.toUpperCase()} · ${book.author?.trim() || `${book.wordCount ?? 0} words`}`,
          keywords: [
            book.title,
            book.author,
            book.fileName,
            isNote ? 'note markdown' : '',
            ...(isNote ? book.tags : []),
          ],
          icon: isNote ? 'note' : 'book-open',
          onRun: () => {
            if (isNote) {
              navigate(`/note/${book.id}`);
              return;
            }
            if (book.hasLocalPdf === false) {
              toast(
                'This document isn’t stored on this device yet. Import it from Library.',
                { tone: 'error' },
              );
              navigate('/import');
              return;
            }
            navigate(`/reader/${book.id}`);
          },
        });
      });

    items.push(
       {
         id: 'library-new-note',
         group: 'Library',
         label: 'New note',
         subtitle: 'Create a Markdown note stored on this device',
         keywords: ['markdown', 'note', 'write', 'knowledge'],
         icon: 'note',
         onRun: () => {
           void createNote({}).then((id) => navigate(`/note/${id}`));
         },
       },
       {
         id: 'quick-capture',
         group: 'Library',
         label: 'Quick capture',
         subtitle: isTauriRuntime()
           ? 'Open the desktop quick-capture window'
           : 'Capture a note without leaving this page',
         keywords: ['capture', 'quick', 'inbox', 'scratch', 'note', 'shortcut'],
         icon: 'note',
         onRun: () => {
           if (isTauriRuntime()) {
             void quickCaptureShowNative().catch(() =>
               toast('Could not open the Quick capture window.', { tone: 'error' }),
             );
           } else {
             window.dispatchEvent(new Event('goosh:quick-capture'));
           }
         },
       },
       {
         id: 'vault-import',
         group: 'Library',
         label: 'Import Obsidian vault',
         subtitle: 'Import a Markdown vault ZIP (web) or folder (desktop)',
         keywords: [
           'obsidian',
           'vault',
           'markdown',
           'frontmatter',
           'wikilinks',
           'import',
           'zip',
         ],
         icon: 'upload',
         onRun: () => navigate('/settings?section=interop'),
       },
       {
         id: 'vault-export',
         group: 'Library',
         label: 'Export Obsidian vault',
         subtitle: 'Export selected personal notes as a portable Markdown vault',
         keywords: ['obsidian', 'vault', 'markdown', 'export', 'zip', 'folder'],
         icon: 'upload',
         onRun: () => navigate('/settings?section=interop'),
       },
      {
        id: 'library-import',
        group: 'Library',
        label: 'Import & capture',
        subtitle:
          'Import PDF, Markdown, text, HTML, EPUB, DOCX and images (OCR), paste Markdown/HTML, or clip a URL on desktop.',
        keywords: [
          'add book',
          'open file',
          'scanned',
          'ocr',
          'markdown',
          'epub',
          'docx',
          'html',
          'paste',
          'capture',
          'url',
        ],
        icon: 'upload',
        onRun: () => navigate('/import'),
      },
      {
        id: 'search-library',
        group: 'Library',
        label: 'Search library',
        subtitle: 'Search every note, PDF, EPUB, HTML, DOCX and OCR passage offline',
        keywords: ['find', 'notes', 'pdf', 'passages', 'index', 'query'],
        icon: 'search',
        onRun: () => navigate('/search'),
      },
      {
        id: 'publish-site',
        group: 'Library',
        label: 'Publish a static site',
        subtitle:
          'Export selected notes and documents as a self-contained website or ZIP',
        keywords: ['publish', 'export', 'static site', 'zip', 'share', 'offline', 'html'],
        icon: 'upload',
        onRun: () => navigate('/publish'),
      },
      {
        id: 'retrieve-library',
        group: 'Library',
        label: 'Retrieve from library',
        subtitle: 'Hybrid lexical + semantic + graph retrieval with citations',
        keywords: [
          'retrieve',
          'graph rag',
          'hybrid',
          'semantic',
          'embeddings',
          'vector',
          'passages',
          'citations',
        ],
        icon: 'sparkle',
        onRun: () => navigate('/retrieve'),
      },
      {
        id: 'library-search',
        group: 'Library',
        label: 'Filter library list',
        keywords: ['find book', 'filter', 'query', 'search'],
        onRun: () => navigate('/library?focus=1'),
      },
      {
        id: 'library-collections',
        group: 'Library',
        label: 'Manage collections',
        subtitle: 'Create, rename, delete, and filter by collection',
        keywords: ['tags', 'folders', 'organize', 'shelves'],
        onRun: () => navigate('/library?collections=1'),
      },
      {
        id: 'library-queue',
        group: 'Library',
        label: 'Open reading queue',
        subtitle: 'Ordered up-next list and resume next',
        keywords: ['up next', 'want to read', 'reorder', 'queue'],
        icon: 'queue',
        onRun: () => navigate('/library?queue=1'),
      },
      ...(Object.keys(LIBRARY_SORT_LABELS) as LibrarySortKey[]).map((sort) => ({
        id: `sort-${sort}`,
        group: 'Library',
        label: `Sort library: ${LIBRARY_SORT_LABELS[sort]}`,
        keywords: ['order', 'sort'],
        onRun: () => {
          void setLibraryPrefs({ sort });
          navigate('/library');
        },
      })),
      ...(Object.keys(LIBRARY_FILTER_LABELS) as LibraryFilterKey[]).map((filter) => ({
        id: `filter-${filter}`,
        group: 'Library',
        label: `Filter library: ${LIBRARY_FILTER_LABELS[filter]}`,
        keywords: ['status', 'filter', 'unfinished'],
        onRun: () => {
          void setLibraryPrefs({ filter });
          navigate('/library');
        },
      })),
      {
        id: 'library-export',
        group: 'Library',
        label: 'Export annotations for a book',
        subtitle: 'Choose a book and export locally',
        keywords: ['download', 'markdown', 'json', 'highlights'],
        onRun: () => setExportOpen(true),
      },
      {
        id: 'library-backup-export',
        group: 'Library',
        label: 'Back up library data',
        subtitle: 'Versioned JSON without PDFs or API keys',
        keywords: ['backup', 'export', 'save', 'restore'],
        onRun: () => {
          void (async () => {
            try {
              const { json, fileName } = await exportBackup();
              const saved = await downloadTextFile(fileName, json, 'application/json');
              if (!saved) return;
              toast(
                `Backup saved as ${fileName}. It contains no PDFs or API keys.`,
                { tone: 'success' },
              );
            } catch {
              toast('Could not save the backup. Try again.', { tone: 'error' });
            }
          })();
        },
      },
      {
        id: 'library-backup-import',
        group: 'Library',
        label: 'Restore from backup',
        subtitle: 'Validate a Goosh backup and confirm before applying',
        keywords: ['backup', 'import', 'restore'],
        onRun: () => navigate('/settings?section=data'),
      },
      {
        id: 'help-shortcuts',
        group: 'Help',
        label: 'Keyboard shortcuts',
        keywords: ['keys', 'shortcuts', 'help'],
        shortcut: '?',
        icon: 'info',
        onRun: onOpenShortcuts,
      },
      {
        id: 'help-about',
        group: 'Help',
        label: 'About Goosh & privacy',
        keywords: ['version', 'licenses', 'local-first', 'privacy', 'ocr'],
        icon: 'info',
        onRun: () => navigate('/settings?section=about'),
      },
    );
    return items;
  }, [
    documents,
    location.pathname,
    navigate,
    onOpenShortcuts,
    settings.sidebarCollapsed,
    zenMode,
    setLibraryPrefs,
    toggleSidebar,
    toast,
    updateReaderSettings,
    exportBackup,
  ]);

  const filtered = useMemo(
    () => filterPaletteCommands(commands, query),
    [commands, query],
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelected(0);
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open) {
      if (!dialog) return;
      if (!dialog.open) {
        previousFocusRef.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      }
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    if (dialog?.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previous && previous.isConnected) previous.focus();
  }, [open]);

  useEffect(() => {
    if (selected >= filtered.length) {
      setSelected(filtered.length === 0 ? 0 : filtered.length - 1);
    }
  }, [filtered.length, selected]);

  const runCommand = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onClose();
    window.setTimeout(() => command.onRun(), 0);
  };

  if (!open) return null;

  let lastGroup = '';
  const total = filtered.length;

  return (
    <>
      <dialog
        ref={dialogRef}
        className="palette-dialog"
        aria-label="Command palette"
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
        onKeyDown={(event: ReactKeyboardEvent<HTMLDialogElement>) => {
          if (event.key !== 'Tab') return;
          const dialog = dialogRef.current;
          if (!dialog) return;
          const focusable = Array.from(
            dialog.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((element) => element.tabIndex >= 0);
          if (focusable.length === 0) {
            event.preventDefault();
            return;
          }
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          const active = document.activeElement;
          if (
            event.shiftKey &&
            (active === first || !dialog.contains(active))
          ) {
            event.preventDefault();
            last.focus();
          } else if (
            !event.shiftKey &&
            (active === last || !dialog.contains(active))
          ) {
            event.preventDefault();
            first.focus();
          }
        }}
        onClick={(event) => {
          if (event.target === dialogRef.current) onClose();
        }}
      >
        <div className="palette-card">
          <div className="palette-head">
            <Icon name="search" size={18} />
            <input
              ref={inputRef}
              id="palette-search"
              name="palette-search"
              className="palette-input"
              type="search"
              value={query}
              role="combobox"
              aria-label="Search commands"
              aria-expanded="true"
              aria-controls="palette-listbox"
              aria-autocomplete="list"
              aria-activedescendant={
                filtered[selected] ? `palette-option-${selected}` : undefined
              }
              placeholder="Go to, read, library, help…"
              onChange={(event) => {
                setQuery(event.target.value);
                setSelected(0);
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setSelected((prev) =>
                    Math.min(filtered.length - 1, prev + 1),
                  );
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setSelected((prev) => Math.max(0, prev - 1));
                } else if (event.key === 'PageDown') {
                  event.preventDefault();
                  setSelected((prev) =>
                    Math.min(filtered.length - 1, prev + 6),
                  );
                } else if (event.key === 'PageUp') {
                  event.preventDefault();
                  setSelected((prev) => Math.max(0, prev - 6));
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  runCommand(filtered[selected]);
                 } else if (event.key === 'Home') {
                   event.preventDefault();
                   setSelected(0);
                 } else if (event.key === 'End') {
                   event.preventDefault();
                   setSelected(filtered.length - 1);
                 } else if (event.key === 'Escape') {
                   event.preventDefault();
                   onClose();
                 }
              }}
            />
            <button
              type="button"
              className="icon-btn"
              aria-label="Close command palette"
              onClick={onClose}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          <div
            className="palette-list"
            ref={listRef}
            id="palette-listbox"
            role={filtered.length > 0 ? 'listbox' : undefined}
            aria-label={filtered.length > 0 ? 'Commands' : undefined}
            tabIndex={-1}
          >
            {filtered.length === 0 ? (
              <div className="palette-empty">
                <strong>No commands match “{query}”</strong>
                <p className="muted small">
                  Try a destination, book title, or an action such as export,
                  queue, or shortcuts.
                </p>
              </div>
            ) : (
              filtered.map((command, index) => {
                const showHeader = command.group !== lastGroup;
                lastGroup = command.group;
                return (
                  <div key={command.id} role="presentation">
                    {showHeader ? (
                      <div className="palette-group-label" role="presentation">
                        {command.group}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      id={`palette-option-${index}`}
                      role="option"
                      tabIndex={-1}
                      className={`palette-row ${index === selected ? 'is-selected' : ''}`}
                      aria-selected={index === selected}
                      onMouseEnter={() => setSelected(index)}
                      onClick={() => runCommand(command)}
                    >
                      <span className="palette-row-main">
                        <strong>{command.label}</strong>
                        {command.subtitle ? (
                          <span className="muted small">{command.subtitle}</span>
                        ) : null}
                      </span>
                      {command.shortcut ? (
                        <kbd className="keycap">{command.shortcut}</kbd>
                      ) : null}
                    </button>
                  </div>
                );
              })
            )}
          </div>
          <div className="palette-footer">
            <span>↑ ↓ to choose · Enter to run · Esc to close</span>
            <span className="sr-only" aria-live="polite">
              {filtered[selected]
                ? `Selected ${filtered[selected].label}, ${selected + 1} of ${total}`
                : 'No commands match'}
            </span>
          </div>
        </div>
      </dialog>
      <AnnotationExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
      />
    </>
  );
}

