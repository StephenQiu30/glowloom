import { documentTitle, numberedDocumentTitle, source } from '@/lib/source';
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from 'fumadocs-ui/layouts/spacious/page';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/components/mdx';
import type { Metadata } from 'next';
import { createRelativeLink } from 'fumadocs-ui/mdx';
import { getPageImageUrl, gitConfig } from '@/lib/shared';

export default async function Page(props: PageProps<'/docs/[[...slug]]'>) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const MDX = page.data.body;
  const markdownUrl = `${page.url}.md`;
  const RelativeLink = createRelativeLink(source, page);
  const sourcePath = page.path;
  const repository = `https://github.com/${gitConfig.user}/${gitConfig.repo}/blob/${gitConfig.branch}/`;
  function resolveLink(href?: string) {
    if (!href || /^(?:[a-z][a-z\d+.-]*:|[\/#?])/i.test(href)) return href;
    const file = new URL(href, repository + 'workspace/' + sourcePath);
    if (
      !file.href.startsWith(repository + 'workspace/') ||
      file.href.startsWith(repository + 'workspace/archive/') ||
      file.href.startsWith(repository + 'workspace/tests/') ||
      file.pathname.endsWith('/workspace/README.md')
    )
      return file.href;
    return href.startsWith('.') ? href : './' + href;
  }

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{documentTitle(page)}</DocsTitle>
      <DocsDescription className="mb-0">
        {page.data.description}
      </DocsDescription>
      <div className="docs-actions flex flex-row gap-2 items-center border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdownUrl} />
        <ViewOptionsPopover
          markdownUrl={markdownUrl}
          githubUrl={`https://github.com/${gitConfig.user}/${gitConfig.repo}/blob/${gitConfig.branch}/workspace/${encodeURI(page.path)}`}
        />
      </div>
      <DocsBody>
        <MDX
          components={getMDXComponents({
            ...(numberedDocumentTitle(page.path)
              ? { h1: ({ id }) => (id ? <span id={id} /> : null) }
              : {}),
            a: ({ href, ...props }) => (
              <RelativeLink {...props} href={resolveLink(href)} />
            ),
          })}
        />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source
    .generateParams()
    .map(({ slug }) => ({ slug: slug.map(decodeURI) }));
}

export async function generateMetadata(
  props: PageProps<'/docs/[[...slug]]'>,
): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  return {
    title: documentTitle(page),
    description: page.data.description,
    openGraph: {
      images: getPageImageUrl(page).url,
    },
  };
}
