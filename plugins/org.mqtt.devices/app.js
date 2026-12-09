const oih = require('./utils/oih.js');

App({
  globalData: {
    // The connection to the broker the pages share (utils/session.js).
    session: null,
  },
  onLaunch(options) {
    // The app passes the launch context in the query of the entry page.
    try {
      oih.init(options);
    } catch (error) {
      // The page asks the app again (oih.ready) and shows the error.
      console.warn(error.message);
    }
  },
});
