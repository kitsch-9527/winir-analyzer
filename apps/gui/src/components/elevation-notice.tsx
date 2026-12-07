import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";

import { isElevated } from "~/lib/host-env";

/**
 * 「以管理员运行 ⇒ 拖拽必然不可用」的提示。
 *
 * 拖放靠窗口消息实现，而 UIPI 会拦掉「低完整性 → 高完整性」的消息；所以管理员身份运行时，
 * 从资源管理器拖文件进来**完全没有任何反应**（连原生 onDragDropEvent 都不触发），
 * 用户只能看到禁止光标。这条提示把它变成一句可执行的话。判定见 `lib/host-env.ts`。
 *
 * 不用 `useAsyncData`：这不是取数三态，只是一个布尔能力位，且失败要静默降级为"不提示"。
 */
export function ElevationNotice() {
  const [elevated, setElevated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void isElevated().then((value) => {
      if (!cancelled) setElevated(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!elevated) return null;

  return (
    <div
      data-testid="elevation-notice"
      className="flex items-start gap-2 rounded-md border border-amber-600/40 bg-amber-600/10 px-3 py-2 text-left text-xs text-amber-600"
    >
      <ShieldAlert className="mt-px size-4 shrink-0" />
      <span>
        当前以<b>管理员身份</b>运行：Windows（UIPI）会阻止从资源管理器拖入文件，拖拽不会有任何反应。
        请改用「选择文件 / 目录」，或以普通权限重启本程序。
      </span>
    </div>
  );
}
