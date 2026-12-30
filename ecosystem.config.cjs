// Used by deploy/release.sh, which runs the migrations before starting the app
module.exports = {
    apps : [{
      name: "facturama-api",
      cwd: __dirname,
      // node is run directly: with "npm run start", PM2 only watches the npm process
      script: process.execPath,
      args: "--experimental-specifier-resolution=node src/server.js",
      interpreter: "none",
      instances: 1,
      exec_mode: "fork",
      max_memory_restart: "400M",
      // Time to finish the invoice being issued. See src/server.js
      kill_timeout: 10000,
      env: {
        NODE_ENV: "development"
      },
      env_production: {
        NODE_ENV: "production"
      },
    }]
}
