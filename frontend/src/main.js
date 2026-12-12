import './styles.css';
import {FoodTinderApp} from './app.js';
import {RealApi} from './api/real-api.js';
import {installPhotoLoader} from './utils/photo-loader.js';

installPhotoLoader();

const app = new FoodTinderApp({
  root: document.querySelector('#app'),
  dialog: document.querySelector('#app-dialog'),
  introDialog: document.querySelector('#feed-intro-dialog'),
  toast: document.querySelector('#toast'),
  api: new RealApi(),
});

app.start();
