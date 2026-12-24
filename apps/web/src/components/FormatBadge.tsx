import type { DocumentFormat } from '../types';
import { formatLabel } from '../lib/notes';
import { Icon, type IconName } from './Icons';

const FORMAT_ICONS: Record<DocumentFormat, IconName> = {
  pdf: 'file-text',
  epub: 'book-open',
  markdown: 'note',
  html: 'file-text',
  docx: 'file-text',
  text: 'type',
  image: 'image',
};

export function FormatBadge({ format }: { format: DocumentFormat }) {
  return (
    <span className="format-badge" data-format={format}>
      <Icon name={FORMAT_ICONS[format] ?? 'file-text'} size={12} />
      {formatLabel(format)}
    </span>
  );
}

export default FormatBadge;
