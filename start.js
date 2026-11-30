// Start the school website with permanent storage.
// Render start command:  node start.js
const persist = require('./persist');

persist.restore()
  .then(() => {
    require('./server.js');
    persist.startSaving();
  })
  .catch(err => {
    // Never start with old data when the backup could not be read: it would overwrite the good copy.
    console.error('❌ Could not connect to the Neon database. Not starting.', err);
    process.exit(1);
  });
