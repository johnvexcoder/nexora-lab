import { useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { FIELD } from '@/components/alerts/parts';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

/** Something to copy. Without HTTPS browsers have no clipboard; then it gets selected. */
export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function copy() {
    input.current?.select();
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(value);
      else if (!document.execCommand('copy')) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      /* it is selected: Ctrl+C does it */
    }
  }
  return (
    <div className="flex items-center gap-2">
      <input ref={input} readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} className={cn(FIELD, 'font-mono text-xs!')} />
      <Button variant="outline" icon={copied ? <Check /> : <Copy />} onClick={() => void copy()} className="shrink-0">{copied ? 'Copied' : 'Copy'}</Button>
    </div>
  );
}
