import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  output: 'standalone',
  reactStrictMode: true,
  async redirects() {
    return [
      {
        source: '/',
        destination: '/docs',
        permanent: false,
      },
      {
        source: '/read',
        destination: '/docs',
        permanent: false,
      },
      {
        source: '/read/:path*',
        destination: '/docs/:path*',
        permanent: false,
      },
      // Next.js matches non-ASCII slugs against the escaped request path.
      ...[
        ['/docs/plan/', ''],
        ['/docs/plan/', '.md'],
        ['/llms.mdx/docs/plan/', '.md'],
      ].map(([prefix, suffix]) => ({
        source: encodeURI(`${prefix}11-AI平台接入实施验证与上线手册${suffix}`),
        destination: encodeURI(
          `${prefix}10-AI平台接入与预设管理实施计划${suffix}`,
        ),
        permanent: true,
      })),
    ];
  },
  async rewrites() {
    return [
      {
        source: '/docs/:path*.md',
        destination: '/llms.mdx/docs/:path*.md',
      },
      {
        source: '/docs/:path*.txt',
        destination: '/llms.mdx/docs/:path*.txt',
      },
    ];
  },
};

export default withMDX(config);
