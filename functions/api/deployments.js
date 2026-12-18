import { canSeeDeployment, hasGrant } from '../../lib/session.js';

const needPassword = action => new Response(JSON.stringify({ success: false, error: `Enter the ${action} password first.` }), {
    status: 403, headers: { 'Content-Type': 'application/json' },
});

const notFound = () => new Response(JSON.stringify({ success: false, error: 'Not found' }), {
    status: 404, headers: { 'Content-Type': 'application/json' },
});

export async function onRequestGet(context) {
    const { env } = context;
    const user = context.data.user; // set by _middleware.js

    try {
        const url = new URL(context.request.url);
        const search = url.searchParams.get('search') || '';
        const id = url.searchParams.get('id');
        // Role comes from the server-side session, never from the browser.
        const roleId = user.role_id;
        const isAdmin = user.is_admin;

        // Get single deployment with photos
        if (id) {
            if (!(await canSeeDeployment(env, user, id))) return notFound();
            const deployment = await env.DB.prepare('SELECT * FROM deployments WHERE id = ?').bind(id).first();
            if (!deployment) {
                return new Response(JSON.stringify({ success: false, error: 'Not found' }), {
                    status: 404, headers: { 'Content-Type': 'application/json' },
                });
            }
            const { results: photos } = await env.DB.prepare(
                'SELECT id, category, filename, created_at FROM deployment_photos WHERE deployment_id = ?'
            ).bind(id).all();
            return new Response(JSON.stringify({ success: true, data: { ...deployment, photos } }), {
                headers: { 'Content-Type': 'application/json' },
            });
        }

        let query, params;

        // Role-based filtering: regular roles see deployments from users in the same role
        if (!isAdmin) {
            if (search) {
                query = `SELECT * FROM deployments
                         WHERE submitted_by IN (SELECT id FROM users WHERE role_id = ?)
                         AND (merchant_name LIKE ? OR device_type LIKE ?)
                         ORDER BY created_at DESC`;
                params = [roleId, `%${search}%`, `%${search}%`];
            } else {
                query = `SELECT * FROM deployments
                         WHERE submitted_by IN (SELECT id FROM users WHERE role_id = ?)
                         ORDER BY created_at DESC`;
                params = [roleId];
            }
        } else {
            // Admin: see all
            if (search) {
                query = 'SELECT * FROM deployments WHERE merchant_name LIKE ? OR device_type LIKE ? ORDER BY created_at DESC';
                params = [`%${search}%`, `%${search}%`];
            } else {
                query = 'SELECT * FROM deployments ORDER BY created_at DESC';
                params = [];
            }
        }

        const { results } = await env.DB.prepare(query).bind(...params).all();

        // Photo counts for all deployments in one query (was one query per row, which made
        // the list slow: about 170 round trips to D1 for the full list).
        const counts = {};
        if (results.length) {
            const { results: photoCounts } = await env.DB.prepare(
                'SELECT deployment_id, category, COUNT(*) AS count FROM deployment_photos GROUP BY deployment_id, category'
            ).all();
            for (const pc of photoCounts) {
                (counts[pc.deployment_id] ||= {})[pc.category] = pc.count;
            }
        }
        for (const row of results) {
            row.photo_counts = counts[row.id] || {};
        }

        return new Response(JSON.stringify({ success: true, data: results }), {
            headers: { 'Content-Type': 'application/json' },
        });
    } catch (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), {
            status: 500, headers: { 'Content-Type': 'application/json' },
        });
    }
}

export async function onRequestPost(context) {
    const { env, request } = context;

    try {
        const body = await request.json();

        const {
            merchant_name, device_type,
            wifi_ssid, static_ip, anydesk_id, printer_ip,
            windows_firewall_off, sunmi_remote_assistance, device_serial_number,
            check_socket_server_ip, check_printer_connection, check_payment_method,
            check_customer_display,
            check_qr_order, check_close_counter, remark,
            check_google_review,
            device_photos, printer_photos,
        } = body;
        const submitted_by = context.data.user.id; // the logged-in user, not a value from the browser

        if (!merchant_name || !device_type || !wifi_ssid || !static_ip || !anydesk_id || !printer_ip) {
            return new Response(
                JSON.stringify({ success: false, error: 'Missing required fields' }),
                { status: 400, headers: { 'Content-Type': 'application/json' } }
            );
        }

        const hasPhoto = (list) => Array.isArray(list) && list.some(p => p && p.data);
        if (!hasPhoto(device_photos) || !hasPhoto(printer_photos)) {
            return new Response(
                JSON.stringify({ success: false, error: 'Please upload at least 1 device photo and 1 test printer photo' }),
                { status: 400, headers: { 'Content-Type': 'application/json' } }
            );
        }

        // Malaysia timezone (UTC+8) computed in JavaScript
        const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
        const myt = now.toISOString().replace('T', ' ').slice(0, 19);

        // Step 1: Insert deployment record (no photos)
        const result = await env.DB.prepare(`
            INSERT INTO deployments (
                merchant_name, device_type,
                wifi_ssid, static_ip, anydesk_id, printer_ip,
                windows_firewall_off,
                sunmi_remote_assistance, device_serial_number,
                check_socket_server_ip, check_printer_connection,
                check_payment_method, check_customer_display,
                check_qr_order, check_close_counter, remark,
                check_google_review,
                submitted_by,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
            merchant_name, device_type,
            wifi_ssid, static_ip, anydesk_id, printer_ip,
            windows_firewall_off ? 1 : 0,
            sunmi_remote_assistance ? 1 : 0,
            device_serial_number || '',
            check_socket_server_ip ? 1 : 0,
            check_printer_connection ? 1 : 0,
            check_payment_method ? 1 : 0,
            check_customer_display ? 1 : 0,
            check_qr_order ? 1 : 0,
            check_close_counter ? 1 : 0,
            remark || '',
            check_google_review ? 1 : 0,
            submitted_by || null,
            myt
        ).run();

        const deploymentId = result.meta.last_row_id;

        // Step 2: Store photos in R2 and metadata in D1
        const allPhotos = [
            ...(device_photos || []).map(p => ({ ...p, category: 'device' })),
            ...(printer_photos || []).map(p => ({ ...p, category: 'printer' })),
        ];

        let photosSaved = 0;
        let photosSkipped = 0;

        for (const photo of allPhotos) {
            if (!photo.data) {
                photosSkipped++;
                continue;
            }
            try {
                // Convert base64 data URL to binary for R2
                const base64Data = photo.data.split(',')[1] || photo.data;
                const binaryData = Uint8Array.from(atob(base64Data), c => c.charCodeAt(0));

                // Determine content type
                const contentType = photo.data.includes('image/png') ? 'image/png' : 'image/jpeg';

                // Store metadata in D1 (no photo data, just the R2 key)
                const r2Key = `deployments/${deploymentId}/${photo.category}/${photo.filename}`;

                await env.DB.prepare(
                    'INSERT INTO deployment_photos (deployment_id, category, filename, data, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?)'
                ).bind(deploymentId, photo.category, photo.filename, '', r2Key, myt).run();

                // Store actual photo binary in R2
                await env.PHOTOS.put(r2Key, binaryData, {
                    httpMetadata: { contentType },
                    customMetadata: { deploymentId: String(deploymentId), category: photo.category },
                });

                photosSaved++;
            } catch (photoErr) {
                console.error('Photo upload error:', photoErr);
                photosSkipped++;
            }
        }

        return new Response(
            JSON.stringify({
                success: true,
                id: deploymentId,
                photos_saved: photosSaved,
                photos_skipped: photosSkipped,
                warning: photosSkipped > 0 ? `${photosSkipped} photo(s) could not be saved.` : undefined
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
    } catch (error) {
        return new Response(
            JSON.stringify({ success: false, error: error.message }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
    }
}

export async function onRequestPut(context) {
    const { env, request } = context;

    try {
        const body = await request.json();
        const { id, ...fields } = body;

        if (!id) {
            return new Response(
                JSON.stringify({ success: false, error: 'Missing deployment ID' }),
                { status: 400, headers: { 'Content-Type': 'application/json' } }
            );
        }
        if (!(await canSeeDeployment(env, context.data.user, id))) return notFound();
        if (!(await hasGrant(request, env, context.data.user.id, 'edit'))) return needPassword('edit');

        const {
            merchant_name, device_type,
            wifi_ssid, static_ip, anydesk_id, printer_ip,
            windows_firewall_off, sunmi_remote_assistance, device_serial_number,
            check_socket_server_ip, check_printer_connection, check_payment_method,
            check_customer_display,
            check_qr_order, check_close_counter, remark,
            check_google_review
        } = fields;

        await env.DB.prepare(`
            UPDATE deployments SET
                merchant_name = ?, device_type = ?,
                wifi_ssid = ?, static_ip = ?, anydesk_id = ?, printer_ip = ?,
                windows_firewall_off = ?,
                sunmi_remote_assistance = ?, device_serial_number = ?,
                check_socket_server_ip = ?, check_printer_connection = ?,
                check_payment_method = ?, check_customer_display = ?,
                check_qr_order = ?, check_close_counter = ?,
                remark = ?,
                check_google_review = COALESCE(?, check_google_review)
            WHERE id = ?
        `).bind(
            merchant_name, device_type,
            wifi_ssid, static_ip, anydesk_id, printer_ip,
            windows_firewall_off ? 1 : 0,
            sunmi_remote_assistance ? 1 : 0,
            device_serial_number || '',
            check_socket_server_ip ? 1 : 0,
            check_printer_connection ? 1 : 0,
            check_payment_method ? 1 : 0,
            check_customer_display ? 1 : 0,
            check_qr_order ? 1 : 0,
            check_close_counter ? 1 : 0,
            remark || '',
            // left unchanged when the request does not send it
            check_google_review === undefined || check_google_review === null ? null : (check_google_review ? 1 : 0),
            id
        ).run();

        return new Response(
            JSON.stringify({ success: true }),
            { headers: { 'Content-Type': 'application/json' } }
        );
    } catch (error) {
        return new Response(
            JSON.stringify({ success: false, error: error.message }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
    }
}

export async function onRequestDelete(context) {
    const { env } = context;

    try {
        const url = new URL(context.request.url);
        const id = url.searchParams.get('id');

        if (!id) {
            return new Response(
                JSON.stringify({ success: false, error: 'Missing deployment ID' }),
                { status: 400, headers: { 'Content-Type': 'application/json' } }
            );
        }
        if (!(await canSeeDeployment(env, context.data.user, id))) return notFound();
        if (!(await hasGrant(context.request, env, context.data.user.id, 'delete'))) return needPassword('delete');

        // Get photos to delete from R2
        const { results: photos } = await env.DB.prepare(
            'SELECT r2_key FROM deployment_photos WHERE deployment_id = ?'
        ).bind(id).all();

        // Delete photos from R2
        for (const photo of photos) {
            if (photo.r2_key) {
                try {
                    await env.PHOTOS.delete(photo.r2_key);
                } catch (e) {
                    console.error('R2 delete error:', e);
                }
            }
        }

        // Delete from D1
        await env.DB.prepare('DELETE FROM deployment_photos WHERE deployment_id = ?').bind(id).run();
        await env.DB.prepare('DELETE FROM deployments WHERE id = ?').bind(id).run();

        return new Response(
            JSON.stringify({ success: true }),
            { headers: { 'Content-Type': 'application/json' } }
        );
    } catch (error) {
        return new Response(
            JSON.stringify({ success: false, error: error.message }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
    }
}
