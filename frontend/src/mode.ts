// Which app this build is: the Mac's (everything) or the phone's (reviews only, on Vercel). Set
// at build time (VITE_TUTOR_MODE=cloud, scripts/vercel_build.sh), so the phone never flashes the
// Mac's pages before /api/status says what this deployment can do.
export const CLOUD = import.meta.env.VITE_TUTOR_MODE === 'cloud'
