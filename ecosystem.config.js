// Build first: npm run build
// Start:      pm2 start ecosystem.config.js
// Secrets stay in backend/.env. Nest loads that file from cwd.
module.exports = {
  apps: [
    {
      name: "mretail-api",
      cwd: __dirname,
      script: "dist/main.js",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      kill_timeout: 8000,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
