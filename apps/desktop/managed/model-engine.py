"""Read an endpoint-scoped credential from the login keychain before starting Graphiti."""
import ctypes as c
import os
import sys

SEC = c.CDLL('/System/Library/Frameworks/Security.framework/Security')
CF = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
SERVICE = b'Graphiti Console Model API'
PTR = c.c_void_p
UINT = c.c_uint32

def credential(account, new=None, delete=False):
    name = account.encode('ascii')
    entry, data, size = PTR(), PTR(), UINT()
    common = (None, len(SERVICE), SERVICE, len(name), name)
    rc = SEC.SecKeychainFindGenericPassword(*common, c.byref(size), c.byref(data), c.byref(entry))
    try:
        if rc == 0 and delete:
            if SEC.SecKeychainItemDelete(entry) != 0:
                raise RuntimeError('无法移除旧的钥匙串项目。')
            return
        if rc == -25300 and new is not None:
            rc = SEC.SecKeychainAddGenericPassword(*common, len(new), new, None)
        elif rc == 0 and new is not None:
            rc = SEC.SecKeychainItemModifyAttributesAndData(entry, None, len(new), new)
        if rc != 0:
            raise RuntimeError('无法访问模型的 macOS 钥匙串项目。')
        if new is None:
            return c.string_at(data, size.value)
    finally:
        if data:
            SEC.SecKeychainItemFreeContent(None, data)
        if entry:
            CF.CFRelease(entry)

def main():
    action, account = sys.argv[1:3]
    if action == 'put':
        credential(account, sys.stdin.buffer.read(4097))
    elif action == 'delete':
        credential(account, delete=True)
    elif action == 'get':
        sys.stdout.buffer.write(credential(account))
    elif action == 'run':
        key = credential(account).decode() if account != '-' else 'local-model'
        os.environ['GRAPHITI_MODEL_API_KEY'] = key
        os.execv(sys.executable, [sys.executable, *sys.argv[3:]])
    else:
        raise ValueError('未知的模型操作。')

if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('无法启动模型连接或访问 macOS 钥匙串，请回到服务中心重新配置。')
