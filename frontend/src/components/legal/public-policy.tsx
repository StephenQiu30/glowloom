import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import { markdownPlugins } from "@/lib/markdown";
import { PageHeader } from "@/components/layout/page-header";
import { ArrowLeft, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type LegalDocument = {
  title: string;
  sha256: string;
  text: string;
};

// Only links within the versioned package and its contact address are active.
function PolicyBody({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={markdownPlugins}
      skipHtml
      components={{
        h1: () => null,
        img: ({ alt }) => alt,
        a: ({ href, children }) => {
          if (href === "privacy.md" || href === "terms.md")
            return (
              <Link href={href === "privacy.md" ? "/privacy" : "/terms"}>
                {children}
              </Link>
            );
          return href?.startsWith("mailto:") ? (
            <a href={href}>{children}</a>
          ) : (
            children
          );
        },
        table: ({ children }) => <Table>{children}</Table>,
        thead: ({ children }) => <TableHeader>{children}</TableHeader>,
        tbody: ({ children }) => <TableBody>{children}</TableBody>,
        tr: ({ children }) => <TableRow>{children}</TableRow>,
        th: ({ children }) => (
          <TableHead scope="col" className="first:w-[22%]">
            {children}
          </TableHead>
        ),
        td: ({ children }) => (
          <TableCell className="align-top wrap-anywhere whitespace-normal">
            {children}
          </TableCell>
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

export function PublicPolicy({
  document,
  version,
  filename,
}: {
  document: LegalDocument;
  version: string;
  filename: "terms.md" | "privacy.md";
}) {
  return (
    <main className="public-policy">
      <div className="workspace-section-heading">
        <Button variant="ghost" asChild>
          <Link href="/">
            <ArrowLeft aria-hidden="true" data-icon="inline-start" />
            返回织光
          </Link>
        </Button>
        <Button variant="outline" asChild>
          <a href={`/legal/${version}/${filename}`} download>
            <Download aria-hidden="true" data-icon="inline-start" />
            保存本文
          </a>
        </Button>
      </div>
      <PageHeader
        title={document.title}
        description={`协议包 ${version} · 本地审阅版`}
      />
      <Separator />
      <article className="typeset min-w-0 wrap-anywhere [--typeset-size:var(--ui-text-title)]">
        <PolicyBody text={document.text} />
      </article>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost">查看文件校验值</Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Typeset variant="muted" className="px-2 break-all">
            SHA-256 {document.sha256}
          </Typeset>
        </CollapsibleContent>
      </Collapsible>
    </main>
  );
}
