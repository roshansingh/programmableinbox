"use client"

import { Copy } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { categoryBadgeClassName, hasMetadataContent } from "@/lib/enrichment-display"
import { cn } from "@/lib/utils"
import type { PhoneMessage } from "@/lib/api/phones.api"

/** True when the panel would show something; the page renders nothing otherwise. */
export function hasEnrichment(message: PhoneMessage): boolean {
  return message.categories.length > 0 || Boolean(message.extractedOtp) || hasMetadataContent(message.metadata)
}

async function copy(text: string, done: string, failed: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(done)
  } catch {
    toast.error(failed)
  }
}

/**
 * The phone inbox's counterpart of the email page's "Enrichment" side panel:
 * categories, the one-time code and the extracted links. Shown at `lg` and up, as
 * on the email page.
 */
export function PhoneEnrichmentPanel({ message }: { message: PhoneMessage }) {
  if (!hasEnrichment(message)) return null
  return (
    <aside
      aria-label="Enrichment"
      className="w-72 border-l border-border bg-card hidden lg:flex flex-col flex-shrink-0 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-border flex-shrink-0">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Enrichment</p>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {message.categories.length > 0 && (
          <div>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">Categories</p>
            <div className="flex flex-wrap gap-1.5">
              {message.categories.map((cat) => (
                <Badge key={cat} variant="outline" className={cn("text-xs font-normal", categoryBadgeClassName(cat))}>
                  {cat}
                </Badge>
              ))}
            </div>
          </div>
        )}
        {message.extractedOtp && (
          <div>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">OTP</p>
            <div className="flex items-center gap-2">
              <code className="font-mono text-lg bg-muted px-3 py-1.5 rounded tracking-widest text-foreground flex-1 text-center">
                {message.extractedOtp}
              </code>
              <button
                onClick={() => void copy(message.extractedOtp as string, "OTP copied", "Failed to copy OTP")}
                className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                aria-label="Copy OTP"
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
        {hasMetadataContent(message.metadata) && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Metadata</p>
              <button
                onClick={() =>
                  void copy(JSON.stringify(message.metadata, null, 2), "Metadata copied", "Failed to copy metadata")
                }
                className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                aria-label="Copy metadata"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
            <pre className="text-xs font-mono bg-muted rounded p-3 leading-relaxed text-foreground whitespace-pre-wrap break-all">
              {JSON.stringify(message.metadata, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </aside>
  )
}
