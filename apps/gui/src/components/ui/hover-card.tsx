import * as React from "react"
import { HoverCard as HoverCardPrimitive } from "radix-ui"

import { cn } from "~/lib/utils"

// ── 可交互悬浮卡（区别于 Tooltip）：内容层可接收指针——鼠标能移入悬浮框
// 滚动长文本，移出后自动关闭，列表恢复响应。TruncatedWithTooltip 用它承载
// 超长消息全文（chkdsk / 应用错误等多行事件描述）。

function HoverCard({
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  return <HoverCardPrimitive.Root data-slot="hover-card" {...props} />
}

function HoverCardTrigger({
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  return <HoverCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />
}

function HoverCardContent({
  className,
  sideOffset = 4,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) {
  return (
    <HoverCardPrimitive.Portal>
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        sideOffset={sideOffset}
        // 滚轮隔离：React Portal 的事件沿【组件树】冒泡（不走 DOM 树），
        // 不拦住的话虚拟表格祖先的 onWheel 会收到悬浮框里的滚轮——
        // preventDefault 杀掉悬浮框原生滚动并同步滚动列表（用户可见的 bug）。
        onWheel={(e) => e.stopPropagation()}
        className={cn(
          "z-50 w-fit max-w-[520px] rounded-md bg-foreground px-3 py-2 text-xs text-background shadow-md",
          "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {props.children}
      </HoverCardPrimitive.Content>
    </HoverCardPrimitive.Portal>
  )
}

export { HoverCard, HoverCardTrigger, HoverCardContent }
