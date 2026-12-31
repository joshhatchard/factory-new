const { app } = require('electron');
const path = require('node:path');
const { product } = require('../product');

const helperFlag = process.argv.indexOf('--factory-update-helper');
if (app.isPackaged && process.platform === 'darwin' && helperFlag === 1) {
  if (!product.supportsSelfUpdate) app.exit(1);
  else {
    const { runHelper } = require('../update/helper');
    runHelper(process.argv.slice(helperFlag + 1), path.join(app.getPath('appData'), 'Factory'))
      .then(() => app.exit(0), () => app.exit(1));
  }
} else {
  require('./main');
}
