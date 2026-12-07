declare module "react-highlight-words" {
  import type { ReactNode } from "react";

  interface HighlighterProps {
    searchWords: string[];
    textToHighlight: string;
    highlightClassName?: string;
    activeClassName?: string;
    autoEscape?: boolean;
    caseSensitive?: boolean;
    children?: ReactNode;
  }

  const Highlighter: React.FC<HighlighterProps>;
  export default Highlighter;
}
