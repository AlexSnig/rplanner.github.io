import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'./tests/browser',fullyParallel:false,workers:1,timeout:45000,
  use:{headless:true,viewport:{width:1440,height:1000}},
  reporter:'list',
});
