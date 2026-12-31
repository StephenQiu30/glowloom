import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { scriptSections } from "./script-result";
export function ScriptTabs() {
  return (
    <TabsList
      aria-label="剧本工作流"
      className="h-auto max-w-full gap-1 rounded-full bg-transparent p-0"
    >
      {scriptSections.map((name) => (
        <TabsTrigger
          key={name}
          className="h-9 rounded-full border-transparent px-4 text-(length:--ui-text-prompt) shadow-none data-[state=active]:bg-muted data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-white/[0.08]"
          value={name}
        >
          {name}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}
