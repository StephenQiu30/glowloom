import Link from "next/link";
import { Button } from "@/components/ui/button";

export function Copyright() {
  return <>© {new Date().getFullYear()} 织光 Glowloom</>;
}

export function LegalLinks({ compact = false }: { compact?: boolean }) {
  return [
    ["/terms", "服务条款"],
    ["/privacy", "隐私政策"],
  ].map(([href, label]) => {
    const link = (
      <Link key={href} href={href} target="_blank" rel="noopener noreferrer">
        {label}
      </Link>
    );
    return compact ? (
      <Button key={href} asChild variant="link" size="sm">
        {link}
      </Button>
    ) : (
      link
    );
  });
}

export function LegalNotice() {
  return (
    <div className="flex w-full max-w-[27.5rem] items-center gap-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <span className="mr-auto text-xs text-muted-foreground">
        <Copyright />
      </span>
      <LegalLinks compact />
    </div>
  );
}
