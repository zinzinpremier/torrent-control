import BaseClient from './baseclient.js';

export default class C411RuTorrentApi extends BaseClient {

    constructor(serverSettings) {
        super();
        this.settings = serverSettings;
    }

    logIn() {
        const {username, password, hostname, clientOptions} = this.settings;

        // No authentication provided
        if (!(username && password))
            return Promise.resolve();

        // HTTP Basic Auth
        if (!clientOptions.authType || clientOptions.authType === 'httpAuth') {
            this.addAuthRequiredListener(username, password);
            return Promise.resolve();
        }

        // Form Auth
        return new Promise((resolve, reject) => {
            fetch(hostname, {
                method: 'GET',
                credentials: 'include',
            })
            .then((response) => {
                response.text().then((html) => {
                    const page = (new DOMParser()).parseFromString(html, 'text/html');

                    const usernameInput = page.querySelector('[autocomplete="username"]');
                    const passwordInput = page.querySelector('[autocomplete="current-password"]');

                    if (usernameInput === null || passwordInput === null) {
                        resolve();
                        return;
                    }

                    usernameInput.value = username;
                    passwordInput.value = password;

                    const base = page.createElement('base');
                    base.href = response.url;
                    page.head.appendChild(base);

                    let loginForm = new FormData(passwordInput.form);
                    fetch(passwordInput.form.action, {
                        method: passwordInput.form.method.toUpperCase(),
                        credentials: 'include',
                        body: loginForm,
                    })
                    .then((response) => {
                        if (response.status >= 400)
                            throw new Error(chrome.i18n.getMessage('loginError'));

                        response.text().then((html) => {
                            const after_login = (new DOMParser()).parseFromString(html, 'text/html');
                            if (after_login.querySelector('[autocomplete="current-password"]')) {
                                throw new Error(chrome.i18n.getMessage('loginError'));
                            } else{
                                resolve();
                            }
                        })
                    })
                    .catch((error) => reject(error));
                })
                .catch((error) => reject(error));
            })
            .catch((error) => reject(error));
        });
    }

    logOut() {
        this.removeEventListeners();
        return Promise.resolve();
    }

    addTorrentFromC411(c411Url, options = {}) {
        const {hostname, c411ApiKey, c411SessionCookie} = this.settings;

        return new Promise(async (resolve, reject) => {
            try {
                const match = c411Url.match(/https?:\/\/(?:www\.)?c411\.org\/torrents\/([a-z0-9]+)/i);
                if (!match) {
                    throw new Error('Invalid C411 URL format');
                }
                const infohash = match[1];

                const downloadUrl = `https://c411.org/api/torrents/${infohash}/download`;
                console.log('Downloading torrent from C411 API:', downloadUrl);

                const fetchHeaders = {
                    'Accept': 'application/x-bittorrent,application/octet-stream',
                    'X-API-Key': c411ApiKey,
                };

                if (c411SessionCookie) {
                    fetchHeaders['Cookie'] = c411SessionCookie;
                }

                const torrentResponse = await fetch(downloadUrl, {
                    method: 'GET',
                    headers: fetchHeaders,
                });

                const contentType = torrentResponse.headers.get('content-type');

                if (!torrentResponse.ok) {
                    const errorText = await torrentResponse.text();
                    console.error('C411 error response:', errorText);
                    throw new Error(`Failed to download torrent from C411: ${torrentResponse.status} ${torrentResponse.statusText}. Vérifie que ta clé API est correcte.`);
                }

                if (contentType && !contentType.match(/(application\/x-bittorrent|application\/octet-stream)/gi)) {
                    console.warn('Unexpected content type:', contentType);
                    if (contentType.includes('text/html')) {
                        throw new Error('C411 returned HTML instead of torrent file. Vérifie ta clé API et l\'URL du torrent.');
                    }
                }

                const torrentBlob = await torrentResponse.blob();
                console.log('[C411+ruTorrent] Upload du torrent vers ruTorrent...');

                return this._writeTorrentToWatch(torrentBlob, {});
            } catch (error) {
                reject(error);
            }
        });
    }

    addTorrent(torrent, options = {}) {
        return this._writeTorrentToWatch(torrent, options);
    }

    /**
     * Écrit un fichier .torrent via addtorrent.php
     */
    _writeTorrentToWatch(torrent, options = {}) {
        const serverSettings = this.settings;
        const rtHostname = serverSettings.hostname;
        const rtUsername = serverSettings.username;
        const rtPassword = serverSettings.password;

        const baseUrl = rtHostname.replace(/\/$/, '');
        const uploadUrl = `${baseUrl}/php/addtorrent.php?json=1`;

        console.log('[C411+ruTorrent] Upload via addtorrent.php vers:', uploadUrl);

        // 1. On s'assure d'être loggé (déclenche le Form Auth si nécessaire)
        return this.logIn().then(() => {
            return new Promise((resolve, reject) => {
                const formData = new FormData();
                formData.append('torrent_file[]', torrent, 'addon_' + Date.now() + '.torrent');

                if (options.paused) formData.append('torrents_start_stopped', '1');
                if (options.path) formData.append('dir_edit', options.path);
                if (options.label) formData.append('label', options.label);

                // 2. Header HTTP Basic Auth (évite l'erreur "embedded credentials" de Firefox)
                const authHeader = 'Basic ' + btoa(`${rtUsername}:${rtPassword}`);

                fetch(uploadUrl, {
                    method: 'POST',
                    credentials: 'include', // Envoie les cookies de session (Form Auth)
                    headers: {
                        'Authorization': authHeader // Envoie le Basic Auth
                    },
                    body: formData
                })
                .then(response => {
                    if (!response.ok) {
                        return response.text().then(errorText => {
                            console.error('[C411+ruTorrent] Échec addtorrent.php (Status', response.status, '):', errorText);
                            throw new Error(`Échec de l'upload: ${response.status}`);
                        });
                    }
                    return response.json();
                })
                .then(json => {
                    console.log('[C411+ruTorrent] Réponse:', json);
                    if (json.result && json.result === 'Success') {
                        console.log('[C411+ruTorrent] Torrent ajouté avec succès!');
                        resolve();
                    } else {
                        throw new Error('Erreur lors de l\'ajout du torrent: ' + (json.result || 'inconnue'));
                    }
                })
                .catch(error => reject(error));
            });
        });
    }

    _arrayBufferToBase64(buffer) {
        let binary = '';
        const bytes = new Uint8Array(buffer);
        const len = bytes.byteLength;
        for (let i = 0; i < len; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    addTorrentUrl(url, options = {}) {
        const serverSettings = this.settings;
        const rtHostname = serverSettings.hostname;
        const rtUsername = serverSettings.username;
        const rtPassword = serverSettings.password;

        let params = new URLSearchParams();
        params.append('json', '1');
        params.append('url', url);

        if (options.paused) params.append('torrents_start_stopped', options.paused.toString());
        if (options.path) params.append('dir_edit', options.path);
        if (options.label) params.append('label', options.label);
        if (options.fast_resume) params.append('fast_resume', '1');

        const baseUrl = rtHostname.replace(/\/$/, '');
        const uploadUrl = `${baseUrl}/php/addtorrent.php?` + params.toString();

        console.log('[C411+ruTorrent] Add URL vers:', uploadUrl);
        const authHeader = 'Basic ' + btoa(`${rtUsername}:${rtPassword}`);

        return this.logIn().then(() => {
            return new Promise((resolve, reject) => {
                fetch(uploadUrl, {
                    method: 'GET',
                    credentials: 'include',
                    headers: {
                        'Authorization': authHeader
                    }
                })
                .then((response) => this.parseJsonResponse(response))
                .then((json) => {
                    if (json.result && json.result === 'Success')
                        resolve();
                    else
                        throw new Error(chrome.i18n.getMessage('torrentAddError', json.result || ''));
                })
                .catch((error) => reject(error));
            });
        });
    }

    addRssFeed(url) {
        const serverSettings = this.settings;
        const rtHostname = serverSettings.hostname;
        const rtUsername = serverSettings.username;
        const rtPassword = serverSettings.password;

        const baseUrl = rtHostname.replace(/\/$/, '');
        const uploadUrl = `${baseUrl}/plugins/rss/action.php`;

        console.log('[C411+ruTorrent] RSS Feed vers:', uploadUrl);
        const authHeader = 'Basic ' + btoa(`${rtUsername}:${rtPassword}`);

        return this.logIn().then(() => {
            return new Promise((resolve, reject) => {
                let form = new FormData();
                form.append('mode', 'add');
                form.append('url', url);
                form.append('label', '');

                fetch(uploadUrl, {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        'Authorization': authHeader
                    },
                    body: form
                })
                .then((response) => this.parseJsonResponse(response))
                .then((json) => {
                    if (json.errors.length === 0)
                        resolve();
                    else
                        throw new Error(chrome.i18n.getMessage('rssFeedAddError', json.result || ''));
                })
                .catch((error) => reject(error));
            });
        });
    }
}
