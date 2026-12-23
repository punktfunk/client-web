// The client's Tabs ARE @unom/ui's radix tabs, with the console's one correction: @unom/ui draws
// inactive triggers `text-secondary`, which in this palette is a surface colour, so every
// inactive tab would vanish into the strip behind it.
import { cn } from "@unom/ui/lib/utils";
import { Tabs, TabsContent, TabsList as TabsListBase, TabsTrigger as TabsTriggerBase } from "@unom/ui/tabs";
import type { ComponentProps } from "react";

// The strip's 3 px inset in `rem`, and the trigger's height that fills what it leaves.
const TabsList = ({ className, ...props }: ComponentProps<typeof TabsListBase>) => (
  <TabsListBase className={cn("p-[0.1875rem]", className)} {...props} />
);
TabsList.displayName = "TabsList";

const TabsTrigger = ({ className, ...props }: ComponentProps<typeof TabsTriggerBase>) => (
  <TabsTriggerBase
    className={cn(
      "h-[calc(var(--spacing-input-height)-0.375rem)] text-muted-foreground hover:text-foreground data-[state=active]:text-foreground",
      className,
    )}
    {...props}
  />
);
TabsTrigger.displayName = "TabsTrigger";

export { Tabs, TabsContent, TabsList, TabsTrigger };
