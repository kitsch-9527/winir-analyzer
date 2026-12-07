import { useState } from "react";
import { Popover, PopoverTrigger, PopoverContent } from "~/components/ui/popover";
import { Button } from "~/components/ui/button";
import { Check, ChevronDown } from "lucide-react";

export const ENCODING_LABELS = [
  "UTF-8", "UTF-16LE", "UTF-16BE",
  "GBK", "Shift_JIS", "EUC-JP", "Big5", "EUC-KR",
  "ISO-8859-1", "Windows-1252", "Windows-1251", "KOI8-R",
] as const;

export interface EncodingPopoverProps {
  currentEncoding: string;
  confidence: number;
  onEncodingChange: (encoding: string) => void;
}

export function EncodingPopover({
  currentEncoding,
  confidence,
  onEncodingChange,
}: EncodingPopoverProps) {
  const [open, setOpen] = useState(false);

  const confidenceLabel =
    confidence >= 100 ? "(BOM 确定)" :
    confidence >= 80 ? `(${confidence}% 置信)` :
    confidence > 0 ? `(${confidence}% 推测)` :
    "(文件过小，无法检测)";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-5 px-1 text-xs font-mono text-muted-foreground hover:text-foreground"
        >
          {currentEncoding}
          <ChevronDown className="ml-0.5 h-3 w-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-48 p-1" align="start">
        <div className="px-2 py-1 text-xs text-muted-foreground border-b mb-1">
          {confidenceLabel}
        </div>
        <div className="flex flex-col gap-0.5">
          {ENCODING_LABELS.map((enc) => (
            <Button
              key={enc}
              variant="ghost"
              size="sm"
              className="justify-start h-7 px-2 text-xs font-mono"
              onClick={() => {
                onEncodingChange(enc);
                setOpen(false);
              }}
            >
              {enc === currentEncoding && (
                <Check className="mr-1.5 h-3 w-3" />
              )}
              {enc === currentEncoding ? (
                <span className="font-medium">{enc}</span>
              ) : enc}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
