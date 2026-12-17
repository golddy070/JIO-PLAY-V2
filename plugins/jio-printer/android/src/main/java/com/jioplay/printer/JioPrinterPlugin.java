package com.jioplay.printer;

import android.Manifest;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@CapacitorPlugin(
    name = "JioPrinter",
    permissions = {
        @Permission(alias = "bluetoothConnect", strings = { Manifest.permission.BLUETOOTH_CONNECT })
    }
)
public class JioPrinterPlugin extends Plugin {
    private static final UUID SPP_UUID =
        UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    @PluginMethod
    public void getPairedDevices(PluginCall call) {
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "pairedDevicesPermissionCallback");
            return;
        }
        resolvePairedDevices(call);
    }

    @PermissionCallback
    private void pairedDevicesPermissionCallback(PluginCall call) {
        if (!hasConnectPermission()) {
            call.reject("Bluetooth permission is required to list paired printers.");
            return;
        }
        resolvePairedDevices(call);
    }

    private void resolvePairedDevices(PluginCall call) {
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) {
                call.reject("This Android device does not support Bluetooth.");
                return;
            }
            JSArray list = new JSArray();
            for (BluetoothDevice device : adapter.getBondedDevices()) {
                JSObject item = new JSObject();
                item.put("id", device.getAddress());
                item.put("name", safeName(device));
                list.put(item);
            }
            JSObject result = new JSObject();
            result.put("devices", list);
            call.resolve(result);
        } catch (SecurityException e) {
            call.reject("Bluetooth permission was denied.", e);
        } catch (Exception e) {
            call.reject("Could not read paired Bluetooth devices: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void pickPairedPrinter(PluginCall call) {
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "pickPrinterPermissionCallback");
            return;
        }
        showPairedPrinterPicker(call);
    }

    @PermissionCallback
    private void pickPrinterPermissionCallback(PluginCall call) {
        if (!hasConnectPermission()) {
            call.reject("Bluetooth permission is required to select a paired printer.");
            return;
        }
        showPairedPrinterPicker(call);
    }

    private void showPairedPrinterPicker(PluginCall call) {
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) {
                call.reject("This Android device does not support Bluetooth.");
                return;
            }
            final List<BluetoothDevice> devices = new ArrayList<>(adapter.getBondedDevices());
            if (devices.isEmpty()) {
                call.reject("No paired Bluetooth devices found. Pair your thermal printer in Android Bluetooth settings first.");
                return;
            }
            final String[] labels = new String[devices.size()];
            for (int i = 0; i < devices.size(); i++) {
                String name = safeName(devices.get(i));
                labels[i] = name + "  (" + devices.get(i).getAddress() + ")";
            }
            new Handler(Looper.getMainLooper()).post(() -> new AlertDialog.Builder(getContext())
                .setTitle("Choose Bluetooth Classic printer")
                .setItems(labels, (dialog, which) -> {
                    BluetoothDevice selected = devices.get(which);
                    JSObject result = new JSObject();
                    result.put("id", selected.getAddress());
                    result.put("name", safeName(selected));
                    call.resolve(result);
                })
                .setNegativeButton("Cancel", (dialog, which) -> call.reject("Printer selection cancelled."))
                .setOnCancelListener(dialog -> call.reject("Printer selection cancelled."))
                .show());
        } catch (SecurityException e) {
            call.reject("Bluetooth permission was denied.", e);
        } catch (Exception e) {
            call.reject("Could not open printer selection: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void printClassic(PluginCall call) {
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "printPermissionCallback");
            return;
        }
        startClassicPrint(call);
    }

    @PermissionCallback
    private void printPermissionCallback(PluginCall call) {
        if (!hasConnectPermission()) {
            call.reject("Bluetooth permission is required to print.");
            return;
        }
        startClassicPrint(call);
    }

    private void startClassicPrint(PluginCall call) {
        String deviceId = call.getString("deviceId");
        String encoded = call.getString("payloadBase64");
        if (deviceId == null || deviceId.trim().isEmpty()) {
            call.reject("Select a paired Bluetooth Classic printer first.");
            return;
        }
        if (encoded == null || encoded.isEmpty()) {
            call.reject("Print data is empty.");
            return;
        }

        final byte[] payload;
        final byte[] finalFeed;
        try {
            payload = Base64.decode(encoded, Base64.DEFAULT);
            String finalFeedEncoded = call.getString("finalFeedBase64");
            finalFeed = (finalFeedEncoded == null || finalFeedEncoded.isEmpty())
                ? new byte[0] : Base64.decode(finalFeedEncoded, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("Print data could not be decoded.", e);
            return;
        }

        final int chunkSize = Math.max(32, Math.min(512, call.getInt("chunkSize", 256)));
        final int delayMs = Math.max(0, Math.min(40, call.getInt("delayMs", 3)));

        new Thread(() -> {
            BluetoothSocket socket = null;
            try {
                BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                if (adapter == null) throw new IllegalStateException("Bluetooth is not supported.");
                if (!adapter.isEnabled()) throw new IllegalStateException("Turn Bluetooth ON and try again.");
                // This transport only uses already-paired devices; no discovery scan is started.

                BluetoothDevice device = adapter.getRemoteDevice(deviceId);
                Exception lastError = null;

                try {
                    socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                    socket.connect();
                } catch (Exception secureError) {
                    lastError = secureError;
                    closeQuietly(socket);
                    socket = null;
                }

                if (socket == null) {
                    try {
                        socket = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
                        socket.connect();
                    } catch (Exception insecureError) {
                        lastError = insecureError;
                        closeQuietly(socket);
                        socket = null;
                    }
                }

                if (socket == null) {
                    try {
                        Method fallback = device.getClass().getMethod("createRfcommSocket", int.class);
                        socket = (BluetoothSocket) fallback.invoke(device, 1);
                        socket.connect();
                    } catch (Exception channelError) {
                        if (lastError != null) channelError.addSuppressed(lastError);
                        throw channelError;
                    }
                }

                OutputStream output = socket.getOutputStream();
                int chunks = 0;
                for (int offset = 0; offset < payload.length; offset += chunkSize) {
                    int count = Math.min(chunkSize, payload.length - offset);
                    output.write(payload, offset, count);
                    chunks++;
                    if (delayMs > 0 && offset + count < payload.length) Thread.sleep(delayMs);
                }
                output.flush();

                // A successful RFCOMM write/flush means Android handed off the bytes;
                // it does not mean the thermal printer has finished rendering the raster.
                // Read GS v 0 raster height from the ESC/POS payload (ESC @ is bytes 0-1,
                // GS v 0 header starts at byte 2; height is little-endian at bytes 8-9).
                int rasterHeight = 0;
                if (payload.length >= 10 &&
                    (payload[2] & 0xFF) == 0x1D &&
                    (payload[3] & 0xFF) == 0x76 &&
                    (payload[4] & 0xFF) == 0x30) {
                    rasterHeight = (payload[8] & 0xFF) | ((payload[9] & 0xFF) << 8);
                }
                // Wait for the printer to consume the full raster before issuing feed.
                // Bound the wait so unusually long slips do not hold the print lock forever.
                long rasterDrainMs = Math.max(2000L, Math.min(10000L, 1500L + (long) rasterHeight * 4L));
                Thread.sleep(rasterDrainMs);

                // Send the small tear-off feed as its own write, after raster processing.
                if (finalFeed.length > 0) {
                    output.write(finalFeed);
                    output.flush();
                    // Keep RFCOMM open long enough for the feed motor to advance the paper.
                    Thread.sleep(1500);
                } else {
                    Thread.sleep(300);
                }

                JSObject result = new JSObject();
                result.put("transport", "bluetooth-classic");
                result.put("deviceId", deviceId);
                result.put("deviceName", safeName(device));
                result.put("bytesSent", payload.length + finalFeed.length);
                result.put("chunksSent", chunks);
                new Handler(Looper.getMainLooper()).post(() -> call.resolve(result));
            } catch (Exception e) {
                String message = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                new Handler(Looper.getMainLooper()).post(() -> call.reject("Bluetooth Classic print failed: " + message, e));
            } finally {
                closeQuietly(socket);
            }
        }, "JioClassicPrinter").start();
    }

    private boolean needsConnectPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasConnectPermission();
    }

    private boolean hasConnectPermission() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    private String safeName(BluetoothDevice device) {
        try {
            String name = device.getName();
            return name == null || name.trim().isEmpty() ? "Bluetooth printer" : name;
        } catch (SecurityException e) {
            return "Bluetooth printer";
        }
    }

    private void closeQuietly(BluetoothSocket socket) {
        if (socket != null) {
            try { socket.close(); } catch (Exception ignored) {}
        }
    }
}
