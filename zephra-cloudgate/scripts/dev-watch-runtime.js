// Node sets this even with --watch-path, where the parent watches files directly.
// Remove it before Next.js forks workers that expect their own IPC message format.
delete process.env.WATCH_REPORT_DEPENDENCIES;
