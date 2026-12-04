/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The app does not use next/image. Turning the optimizer off closes the
  // /_next/image endpoint and the image-optimizer advisories on Next 14.
  images: { unoptimized: true },
  experimental: {
    // Prisma needs to be treated as external in server components/route handlers
    serverComponentsExternalPackages: ["@prisma/client", "bcryptjs"],
  },
};

export default nextConfig;
