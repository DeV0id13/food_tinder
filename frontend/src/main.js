import './styles.css';
import {FoodTinderApp} from './app.js';
import {RealApi} from './api/real-api.js';
import {installPhotoLoader} from './utils/photo-loader.js';
import {showFeedIntroduction} from './utils/feed-introduction.js';

installPhotoLoader();

const app = new FoodTinderApp({
  root: document.querySelector('#app'),
  dialog: document.querySelector('#app-dialog'),
  toast: document.querySelector('#toast'),
  api: new RealApi(),
});

app.start();
showFeedIntroduction(document.querySelector('#feed-intro-dialog'));
